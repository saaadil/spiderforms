import os
import tempfile
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    DATABASE_URL: str
    JWT_SECRET: str
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 12
    MASTER_KEK: str
    SEED_ADMIN_EMAIL: str | None = None
    SEED_ADMIN_PASSWORD: str | None = None
    UPLOAD_DIR: str = "./encrypted_uploads"
    MAX_FILE_SIZE_BYTES: int = 5 * 1024 * 1024  # 5 MB
    ALLOWED_MIME_TYPES: tuple[str, ...] = (
        "application/pdf",
        "image/png",
        "image/jpeg",
    )
    CORS_ORIGINS: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    @property
    def resolved_upload_dir(self) -> Path:
        upload_path = Path(self.UPLOAD_DIR)
        if upload_path.is_absolute():
            return upload_path
        return (Path(__file__).resolve().parent.parent / self.UPLOAD_DIR).resolve()

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        extra="ignore",
    )


settings = Settings()


def verify_upload_dir() -> None:
    """Ensure settings.resolved_upload_dir exists and is writable at startup."""
    upload_dir = settings.resolved_upload_dir
    try:
        upload_dir.mkdir(parents=True, exist_ok=True)
        if not upload_dir.is_dir():
            raise RuntimeError(f"Upload path is not a directory: {upload_dir}")
        with tempfile.NamedTemporaryFile(
            dir=upload_dir,
            prefix=".healthcheck-",
            delete=True,
        ):
            pass
    except OSError as exc:
        raise RuntimeError(
            f"Upload directory is missing or not writable: {upload_dir}"
        ) from exc


def check_upload_dir_ready() -> bool:
    """Read-only check verifying the upload directory exists and is accessible."""
    path = settings.resolved_upload_dir
    return path.is_dir() and os.access(path, os.R_OK | os.W_OK | os.X_OK)
