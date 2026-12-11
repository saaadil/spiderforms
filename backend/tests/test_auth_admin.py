import asyncio
import base64
import binascii
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings, settings
from app.crypto import decrypt_stored_file, encrypt_and_save_file, verify_master_kek
from app.main import app, lifespan
from app.models import Office, User


def test_config_cors_and_resolved_upload_dir():
    assert "http://localhost:5173" in settings.CORS_ORIGINS
    assert "http://127.0.0.1:5173" in settings.CORS_ORIGINS

    rel_settings = Settings(
        DATABASE_URL=settings.DATABASE_URL,
        JWT_SECRET=settings.JWT_SECRET,
        MASTER_KEK=settings.MASTER_KEK,
        UPLOAD_DIR="./encrypted_uploads",
    )
    expected_rel = (Path(__file__).resolve().parent.parent / "encrypted_uploads").resolve()
    assert rel_settings.resolved_upload_dir == expected_rel
    assert rel_settings.resolved_upload_dir.is_absolute()

    abs_settings = Settings(
        DATABASE_URL=settings.DATABASE_URL,
        JWT_SECRET=settings.JWT_SECRET,
        MASTER_KEK=settings.MASTER_KEK,
        UPLOAD_DIR="/tmp/spiderforms_uploads",
    )
    assert abs_settings.resolved_upload_dir == Path("/tmp/spiderforms_uploads")


def test_verify_master_kek_and_cors_preflight(
    client: TestClient, monkeypatch, tmp_path: Path
):
    verify_master_kek()

    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    monkeypatch.chdir("/tmp")
    stored_name, enc_dek, nonce = encrypt_and_save_file(b"hello-spiderforms")
    assert (tmp_path / stored_name).exists()
    assert decrypt_stored_file(stored_name, enc_dek, nonce) == b"hello-spiderforms"

    monkeypatch.setattr(
        settings,
        "MASTER_KEK",
        base64.urlsafe_b64encode(b"too-short-key").decode("ascii"),
    )
    with pytest.raises(RuntimeError, match="32 bytes"):
        verify_master_kek()

    monkeypatch.setattr(settings, "MASTER_KEK", "short")
    with pytest.raises(binascii.Error):
        verify_master_kek()

    resp = client.options(
        "/health",
        headers={
            "Origin": "http://127.0.0.1:5173",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert resp.status_code == 200
    assert resp.headers.get("access-control-allow-origin") == "http://127.0.0.1:5173"


def test_lifespan_normalizes_seed_admin_email(db_session: Session, monkeypatch):
    suffix = uuid4().hex[:8]
    raw_email = f"  SeedAdmin_{suffix}@Test.Local  "

    class _NoAdminSessionProxy:
        def __init__(self, inner: Session):
            self._inner = inner
            self.added = []

        def query(self, model):
            class _EmptyQuery:
                def filter(self, *args, **kwargs):
                    return self

                def first(self):
                    return None

            return _EmptyQuery()

        def add(self, obj):
            self.added.append(obj)
            self._inner.add(obj)

        def commit(self):
            self._inner.commit()

        def close(self):
            pass

    proxy = _NoAdminSessionProxy(db_session)
    monkeypatch.setattr("app.main.SessionLocal", lambda: proxy)
    monkeypatch.setattr(settings, "SEED_ADMIN_EMAIL", raw_email)
    monkeypatch.setattr(settings, "SEED_ADMIN_PASSWORD", "seedpassword123")

    async def _run_lifespan():
        async with lifespan(app):
            pass

    asyncio.run(_run_lifespan())

    seeded = db_session.scalar(
        select(User).where(User.email == f"seedadmin_{suffix}@test.local")
    )
    assert seeded is not None
    assert seeded.role == "ADMIN"


def test_admin_create_office_and_duplicates(
    client: TestClient,
    db_session: Session,
    admin_headers: dict[str, str],
):
    suffix = uuid4().hex[:8]
    office_name = f"Computer Science {suffix}"
    office_email = f"cse_{suffix}@spiderforms.local"

    resp = client.post(
        "/api/admin/offices",
        headers=admin_headers,
        json={
            "name": f"  {office_name}  ",
            "office_type": "DEPARTMENT",
            "email": f"  {office_email.upper()}  ",
            "full_name": "  CSE Office Head  ",
            "password": "officepass123",
        },
    )
    assert resp.status_code == 201
    created = resp.json()
    assert created["name"] == office_name
    assert created["office_type"] == "DEPARTMENT"
    assert created["is_active"] is True
    assert created["office_user"]["email"] == office_email
    assert created["office_user"]["full_name"] == "CSE Office Head"
    assert created["office_user"]["is_active"] is True
    assert "password_hash" not in created["office_user"]

    # Case-insensitive duplicate office name -> 409
    dup_name_resp = client.post(
        "/api/admin/offices",
        headers=admin_headers,
        json={
            "name": f"  {office_name.lower()}  ",
            "office_type": "DEPARTMENT",
            "email": f"other_{suffix}@spiderforms.local",
            "full_name": "Duplicate Name",
            "password": "officepass123",
        },
    )
    assert dup_name_resp.status_code == 409

    # Duplicate email -> 409 without creating a partial Office
    non_created_name = f"Physics {suffix}"
    dup_email_resp = client.post(
        "/api/admin/offices",
        headers=admin_headers,
        json={
            "name": non_created_name,
            "office_type": "DEPARTMENT",
            "email": office_email,
            "full_name": "Duplicate Email",
            "password": "officepass123",
        },
    )
    assert dup_email_resp.status_code == 409
    assert (
        db_session.scalar(select(Office).where(Office.name == non_created_name)) is None
    )


def test_public_departments_returns_only_active_departments(
    client: TestClient,
    office_factory,
):
    suffix = uuid4().hex[:8]
    active_dept, _, _ = office_factory(
        name=f"AAA Active Dept {suffix}",
        office_type="DEPARTMENT",
        is_active=True,
    )
    active_dept_z, _, _ = office_factory(
        name=f"ZZZ Active Dept {suffix}",
        office_type="DEPARTMENT",
        is_active=True,
    )
    inactive_dept, _, _ = office_factory(
        name=f"Inactive Dept {suffix}",
        office_type="DEPARTMENT",
        is_active=False,
    )
    admin_office, _, _ = office_factory(
        name=f"Admin Office {suffix}",
        office_type="ADMIN_OFFICE",
        is_active=True,
    )

    resp = client.get("/api/public/departments")
    assert resp.status_code == 200
    items = resp.json()
    returned_ids = {item["id"] for item in items}

    assert active_dept.id in returned_ids
    assert inactive_dept.id not in returned_ids
    assert admin_office.id not in returned_ids
    assert active_dept_z.id in returned_ids
    names = [item["name"] for item in items]
    assert names.index(active_dept.name) < names.index(active_dept_z.name)


def test_student_signup_validations_and_conflicts(
    client: TestClient,
    dept_office_bundle,
    admin_office_bundle,
):
    dept_office, _, _ = dept_office_bundle
    admin_office, _, _ = admin_office_bundle
    suffix = uuid4().hex[:8].upper()
    roll = f"CS24{suffix}"
    email = f"student_{suffix.lower()}@spiderforms.local"

    resp = client.post(
        "/api/auth/signup/student",
        json={
            "roll_number": f"  {roll.lower()}  ",
            "email": f"  {email.upper()} ",
            "full_name": "  Alice Student  ",
            "password": "password123",
            "department_id": dept_office.id,
            "academic_year": 2,
        },
    )
    assert resp.status_code == 201
    user = resp.json()
    assert user["roll_number"] == roll
    assert user["email"] == email
    assert user["full_name"] == "Alice Student"
    assert user["role"] == "STUDENT"
    assert user["department_id"] == dept_office.id
    assert user["academic_year"] == 2
    assert "password_hash" not in user

    # ADMIN_OFFICE rejected as department -> 400
    bad_dept = client.post(
        "/api/auth/signup/student",
        json={
            "roll_number": f"EC24{suffix}",
            "email": f"ec_{suffix.lower()}@spiderforms.local",
            "full_name": "Bob",
            "password": "password123",
            "department_id": admin_office.id,
            "academic_year": 1,
        },
    )
    assert bad_dept.status_code == 400

    # '@' in roll number rejected -> 422
    bad_roll = client.post(
        "/api/auth/signup/student",
        json={
            "roll_number": f"CS24@{suffix}",
            "email": f"at_{suffix.lower()}@spiderforms.local",
            "full_name": "Bob",
            "password": "password123",
            "department_id": dept_office.id,
            "academic_year": 1,
        },
    )
    assert bad_roll.status_code == 422

    # Duplicate roll_number -> 409
    dup_roll = client.post(
        "/api/auth/signup/student",
        json={
            "roll_number": roll.lower(),
            "email": f"unique_{suffix.lower()}@spiderforms.local",
            "full_name": "Bob",
            "password": "password123",
            "department_id": dept_office.id,
            "academic_year": 3,
        },
    )
    assert dup_roll.status_code == 409

    # Duplicate email -> 409
    dup_email = client.post(
        "/api/auth/signup/student",
        json={
            "roll_number": f"ME24{suffix}",
            "email": email.upper(),
            "full_name": "Bob",
            "password": "password123",
            "department_id": dept_office.id,
            "academic_year": 3,
        },
    )
    assert dup_email.status_code == 409


def test_role_split_login_and_rbac(
    client: TestClient,
    admin_user: User,
    admin_headers: dict[str, str],
    dept_office_bundle,
    student_bundle,
):
    dept_office, office_user, office_headers = dept_office_bundle
    student_user, student_headers = student_bundle

    # Admin login via email -> 200
    r_admin = client.post(
        "/api/auth/login",
        json={"identifier": f"  {admin_user.email.upper()} ", "password": "adminpass123"},
    )
    assert r_admin.status_code == 200
    assert r_admin.json()["user"]["role"] == "ADMIN"

    # Office login via email -> 200
    r_office = client.post(
        "/api/auth/login",
        json={"identifier": office_user.email, "password": "officepass123"},
    )
    assert r_office.status_code == 200
    assert r_office.json()["user"]["role"] == "OFFICE"

    # Student login via roll_number -> 200
    r_student = client.post(
        "/api/auth/login",
        json={"identifier": student_user.roll_number.lower(), "password": "studentpass123"},
    )
    assert r_student.status_code == 200
    assert r_student.json()["user"]["role"] == "STUDENT"

    # Student cannot log in using email -> 401
    r_student_email = client.post(
        "/api/auth/login",
        json={"identifier": student_user.email, "password": "studentpass123"},
    )
    assert r_student_email.status_code == 401

    # Wrong password -> 401
    r_bad_pw = client.post(
        "/api/auth/login",
        json={"identifier": admin_user.email, "password": "wrongpassword"},
    )
    assert r_bad_pw.status_code == 401

    # RBAC: student and office blocked from admin endpoints -> 403
    for headers in (student_headers, office_headers):
        assert client.get("/api/admin/offices", headers=headers).status_code == 403
        assert (
            client.post(
                "/api/admin/offices",
                headers=headers,
                json={
                    "name": "Blocked Office",
                    "office_type": "DEPARTMENT",
                    "email": "blocked@test.local",
                    "full_name": "Blocked",
                    "password": "password123",
                },
            ).status_code
            == 403
        )
        assert (
            client.patch(
                f"/api/admin/offices/{dept_office.id}/status",
                headers=headers,
                json={"is_active": False},
            ).status_code
            == 403
        )

    # Deactivate unreferenced office -> 200 and blocks subsequent office login (401)
    r_deactivate = client.patch(
        f"/api/admin/offices/{dept_office.id}/status",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert r_deactivate.status_code == 200
    assert r_deactivate.json()["is_active"] is False
    assert r_deactivate.json()["office_user"]["is_active"] is False

    r_office_after = client.post(
        "/api/auth/login",
        json={"identifier": office_user.email, "password": "officepass123"},
    )
    assert r_office_after.status_code == 401


def test_patch_office_status_blocks_published_workflow_reference(
    client: TestClient,
    db_session: Session,
    admin_headers: dict[str, str],
    dept_office_bundle,
    second_office_bundle,
    office_factory,
):
    _, _, issuer_headers = dept_office_bundle
    referenced_office, referenced_user, _ = second_office_bundle
    unreferenced_office, _, _ = office_factory(office_type="ADMIN_OFFICE")

    # Create draft form and save workflow referencing referenced_office
    r_form = client.post(
        "/api/forms",
        headers=issuer_headers,
        json={
            "title": "Bonafide Request",
            "fields_schema": [
                {"id": "purpose", "label": "Purpose", "type": "text", "required": True}
            ],
        },
    )
    assert r_form.status_code == 201
    form_id = r_form.json()["id"]

    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=issuer_headers,
        json={
            "nodes": [
                {"client_id": "start", "node_type": "START"},
                {
                    "client_id": "approver",
                    "node_type": "OFFICE",
                    "office_id": referenced_office.id,
                },
                {"client_id": "end", "node_type": "END"},
            ],
            "edges": [
                {"source_client_id": "start", "target_client_id": "approver"},
                {"source_client_id": "approver", "target_client_id": "end"},
            ],
        },
    )
    assert r_wf.status_code == 200

    # Publish the form
    r_pub = client.post(f"/api/forms/{form_id}/publish", headers=issuer_headers)
    assert r_pub.status_code == 200

    # Deactivating referenced_office must fail with 409
    r_block = client.patch(
        f"/api/admin/offices/{referenced_office.id}/status",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert r_block.status_code == 409
    assert (
        r_block.json()["detail"]
        == "Cannot deactivate an office referenced by a published form workflow"
    )

    db_session.refresh(referenced_office)
    db_session.refresh(referenced_user)
    assert referenced_office.is_active is True
    assert referenced_user.is_active is True

    # Deactivating an unreferenced office still succeeds (200)
    r_ok = client.patch(
        f"/api/admin/offices/{unreferenced_office.id}/status",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["is_active"] is False
    assert r_ok.json()["office_user"]["is_active"] is False
