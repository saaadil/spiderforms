import base64
import os
from pathlib import Path
import uuid
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, status
import magic

from app.config import settings


def _get_kek() -> bytes:
    padded = settings.MASTER_KEK.strip()
    padded += "=" * (-len(padded) % 4)
    raw_kek = base64.urlsafe_b64decode(padded)
    if len(raw_kek) != 32:
        raise RuntimeError("MASTER_KEK must decode to 32 bytes (256 bits)")
    return raw_kek


def verify_master_kek() -> None:
    _get_kek()


def validate_uploaded_bytes(raw_bytes: bytes) -> str:
    if len(raw_bytes) == 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty file")
    if len(raw_bytes) > settings.MAX_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="File exceeds 5 MB limit",
        )
    detected_mime = magic.from_buffer(raw_bytes, mime=True)
    if detected_mime not in settings.ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"Unsupported file type: {detected_mime}",
        )
    return detected_mime


def encrypt_and_save_file(raw_bytes: bytes) -> tuple[str, str, str]:
    dek = os.urandom(32)
    file_nonce = os.urandom(12)
    ciphertext = AESGCM(dek).encrypt(file_nonce, raw_bytes, None)

    kek = _get_kek()
    kek_nonce = os.urandom(12)
    wrapped_dek = kek_nonce + AESGCM(kek).encrypt(kek_nonce, dek, None)

    upload_dir = settings.resolved_upload_dir
    upload_dir.mkdir(parents=True, exist_ok=True)
    stored_uuid_name = f"{uuid.uuid4().hex}.enc"
    (upload_dir / stored_uuid_name).write_bytes(ciphertext)

    return (
        stored_uuid_name,
        base64.b64encode(wrapped_dek).decode("utf-8"),
        base64.b64encode(file_nonce).decode("utf-8"),
    )


def decrypt_stored_file(
    stored_uuid_name: str, encrypted_dek_b64: str, file_nonce_b64: str
) -> bytes:
    wrapped_dek = base64.b64decode(encrypted_dek_b64)
    kek_nonce, wrapped_ciphertext = wrapped_dek[:12], wrapped_dek[12:]
    dek = AESGCM(_get_kek()).decrypt(kek_nonce, wrapped_ciphertext, None)

    file_nonce = base64.b64decode(file_nonce_b64)
    safe_name = Path(stored_uuid_name).name
    ciphertext = (settings.resolved_upload_dir / safe_name).read_bytes()
    return AESGCM(dek).decrypt(file_nonce, ciphertext, None)
