import json
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.auth import hash_password, verify_jwt_secret
from app.config import settings, verify_upload_dir
from app.models import User
from tests.conftest import auth_headers_for

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"
PNG_BYTES = (
    b"\x89PNG\r\n\x1a\n"
    b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    b"\x00\x00\x00\x0cIDATx\x9cc```\x00\x00\x00\x04\x00\x01\xf6\x178U"
    b"\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _create_draft_form(
    client: TestClient,
    headers: dict[str, str],
    *,
    title: str = "Lifecycle Form",
    target_departments: list[int] | None = None,
    target_years: list[int] | None = None,
) -> dict:
    r = client.post(
        "/api/forms",
        headers=headers,
        json={
            "title": title,
            "fields_schema": [
                {"id": "reason", "label": "Reason", "type": "text", "required": True},
                {"id": "proof", "label": "Proof", "type": "file", "required": True},
            ],
            "target_departments": target_departments,
            "target_years": target_years,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()


def _publish_single_stage_form(
    client: TestClient,
    headers: dict[str, str],
    *,
    stage_office_id: int,
    title: str = "Lifecycle Form",
    target_departments: list[int] | None = None,
    target_years: list[int] | None = None,
) -> dict:
    draft = _create_draft_form(
        client,
        headers,
        title=title,
        target_departments=target_departments,
        target_years=target_years,
    )
    form_id = draft["id"]

    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers,
        json={
            "nodes": [
                {"client_id": "s", "node_type": "START"},
                {"client_id": "o", "node_type": "OFFICE", "office_id": stage_office_id},
                {"client_id": "e", "node_type": "END"},
            ],
            "edges": [
                {"source_client_id": "s", "target_client_id": "o"},
                {"source_client_id": "o", "target_client_id": "e"},
            ],
        },
    )
    assert r_wf.status_code == 200, r_wf.text

    r_pub = client.post(f"/api/forms/{form_id}/publish", headers=headers)
    assert r_pub.status_code == 200, r_pub.text
    return r_pub.json()


def test_patch_form_status_lifecycle_auth_and_for_update(
    client: TestClient,
    db_session: Session,
    admin_headers: dict[str, str],
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, headers_b = second_office_bundle
    _, student_headers = student_bundle

    # Unlinked OFFICE user
    suffix = uuid4().hex[:8]
    unlinked_user = User(
        email=f"unlinked_lifecycle_{suffix}@test.local",
        full_name="Unlinked Office",
        password_hash=hash_password("officepass123"),
        role="OFFICE",
        office_id=None,
        is_active=True,
    )
    db_session.add(unlinked_user)
    db_session.commit()
    db_session.refresh(unlinked_user)
    unlinked_headers = auth_headers_for(unlinked_user)

    # Draft form starts open=False/is_closed=False and rejects status toggle (409)
    draft = _create_draft_form(client, headers_a, title="Draft Lifecycle")
    draft_id = draft["id"]
    assert draft["is_closed"] is False
    assert (
        client.patch(
            f"/api/forms/{draft_id}/status",
            headers=headers_a,
            json={"is_closed": True},
        ).status_code
        == 409
    )

    # Publish another form
    published = _publish_single_stage_form(
        client,
        headers_a,
        stage_office_id=dept_b.id,
        title="Published Lifecycle",
    )
    form_id = published["id"]
    assert published["is_published"] is True
    assert published["is_closed"] is False

    # Missing form -> 404
    assert (
        client.patch(
            "/api/forms/99999999/status",
            headers=admin_headers,
            json={"is_closed": True},
        ).status_code
        == 404
    )

    # RBAC / IDOR / unauthenticated
    assert (
        client.patch(
            f"/api/forms/{form_id}/status", json={"is_closed": True}
        ).status_code
        == 401
    )
    for blocked_headers in (student_headers, headers_b, unlinked_headers):
        assert (
            client.patch(
                f"/api/forms/{form_id}/status",
                headers=blocked_headers,
                json={"is_closed": True},
            ).status_code
            == 403
        )

    # Issuing office closes published form -> 200, emits FOR UPDATE
    db_session.expire_all()
    conn = db_session.connection()
    executed_sql: list[str] = []

    def _on_sql(conn, cursor, statement, parameters, context, executemany):
        executed_sql.append(statement)

    event.listen(conn, "before_cursor_execute", _on_sql)
    try:
        r_close = client.patch(
            f"/api/forms/{form_id}/status",
            headers=headers_a,
            json={"is_closed": True},
        )
    finally:
        event.remove(conn, "before_cursor_execute", _on_sql)

    assert r_close.status_code == 200
    assert r_close.json()["is_closed"] is True
    assert any("FOR UPDATE" in sql.upper() for sql in executed_sql)

    # Exposed on office list and detail endpoints
    list_item = next(
        f for f in client.get("/api/forms", headers=headers_a).json() if f["id"] == form_id
    )
    assert list_item["is_closed"] is True
    assert client.get(f"/api/forms/{form_id}", headers=headers_a).json()["is_closed"] is True

    # Idempotent repeat close -> 200
    r_close_again = client.patch(
        f"/api/forms/{form_id}/status",
        headers=headers_a,
        json={"is_closed": True},
    )
    assert r_close_again.status_code == 200
    assert r_close_again.json()["is_closed"] is True

    # Referenced office deactivation still blocked even when published form is closed (409)
    assert (
        client.patch(
            f"/api/admin/offices/{dept_b.id}/status",
            headers=admin_headers,
            json={"is_active": False},
        ).status_code
        == 409
    )

    # Issuing office reopens -> 200
    r_reopen = client.patch(
        f"/api/forms/{form_id}/status",
        headers=headers_a,
        json={"is_closed": False},
    )
    assert r_reopen.status_code == 200
    assert r_reopen.json()["is_closed"] is False

    # ADMIN can close & reopen another office's form -> 200
    r_admin_close = client.patch(
        f"/api/forms/{form_id}/status",
        headers=admin_headers,
        json={"is_closed": True},
    )
    assert r_admin_close.status_code == 200
    assert r_admin_close.json()["is_closed"] is True

    r_admin_reopen = client.patch(
        f"/api/forms/{form_id}/status",
        headers=admin_headers,
        json={"is_closed": False},
    )
    assert r_admin_reopen.status_code == 200
    assert r_admin_reopen.json()["is_closed"] is False


def test_closed_form_catalog_visibility_and_submission_blocking(
    client: TestClient,
    dept_office_bundle,
    student_bundle,
    student_factory,
    monkeypatch,
    tmp_path: Path,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    dept_a, _, headers_a = dept_office_bundle
    _, eligible_headers = student_bundle
    _, ineligible_headers = student_factory(department_id=dept_a.id, academic_year=4)

    form = _publish_single_stage_form(
        client,
        headers_a,
        stage_office_id=dept_a.id,
        title="Year-2 Only Scholarship",
        target_departments=[dept_a.id],
        target_years=[2],
    )
    form_id = form["id"]

    # Initially visible in student catalog
    assert any(
        f["id"] == form_id
        for f in client.get("/api/student/forms", headers=eligible_headers).json()
    )
    assert (
        client.get(f"/api/student/forms/{form_id}", headers=eligible_headers).status_code
        == 200
    )

    # Close the form
    assert (
        client.patch(
            f"/api/forms/{form_id}/status",
            headers=headers_a,
            json={"is_closed": True},
        ).status_code
        == 200
    )

    # Excluded from catalog list and hidden on single-form student catalog endpoint
    assert all(
        f["id"] != form_id
        for f in client.get("/api/student/forms", headers=eligible_headers).json()
    )
    assert (
        client.get(f"/api/student/forms/{form_id}", headers=eligible_headers).status_code
        == 404
    )

    # Ineligible student still gets 403
    r_ineligible = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=ineligible_headers,
        data={
            "answers_json": json.dumps({"reason": "Need aid"}),
            "file_field_ids": ["proof"],
        },
        files=[("files", ("proof.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_ineligible.status_code == 403
    assert list(tmp_path.iterdir()) == []

    # Eligible student gets 409 and zero .enc files are written to UPLOAD_DIR
    r_closed_submit = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=eligible_headers,
        data={
            "answers_json": json.dumps({"reason": "Need aid"}),
            "file_field_ids": ["proof"],
        },
        files=[("files", ("proof.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_closed_submit.status_code == 409
    assert r_closed_submit.json()["detail"] == "Form is closed for new submissions"
    assert list(tmp_path.iterdir()) == []

    # Reopen restores catalog visibility and allows 201 submission
    assert (
        client.patch(
            f"/api/forms/{form_id}/status",
            headers=headers_a,
            json={"is_closed": False},
        ).status_code
        == 200
    )
    assert any(
        f["id"] == form_id
        for f in client.get("/api/student/forms", headers=eligible_headers).json()
    )
    assert (
        client.get(f"/api/student/forms/{form_id}", headers=eligible_headers).status_code
        == 200
    )

    r_reopened_submit = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=eligible_headers,
        data={
            "answers_json": json.dumps({"reason": "After reopen"}),
            "file_field_ids": ["proof"],
        },
        files=[("files", ("proof.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_reopened_submit.status_code == 201
    assert len(list(tmp_path.glob("*.enc"))) == 1


def test_inflight_application_continuity_after_form_closed(
    client: TestClient,
    admin_headers: dict[str, str],
    dept_office_bundle,
    student_bundle,
    monkeypatch,
    tmp_path: Path,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    dept_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form = _publish_single_stage_form(
        client,
        headers_a,
        stage_office_id=dept_a.id,
        title="In-Flight Continuity Form",
    )
    form_id = form["id"]

    # Student submits while form is open
    r_sub = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"reason": "Initial submission"}),
            "file_field_ids": ["proof"],
        },
        files=[("files", ("proof.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]

    # Close form immediately after submission
    assert (
        client.patch(
            f"/api/forms/{form_id}/status",
            headers=headers_a,
            json={"is_closed": True},
        ).status_code
        == 200
    )

    # Office requests correction on the in-flight application -> 200
    r_corr = client.post(
        f"/api/office/applications/{app_id}/action",
        headers=headers_a,
        json={"action": "REQUEST_CORRECTION", "comment": "Upload clearer proof"},
    )
    assert r_corr.status_code == 200
    assert r_corr.json()["status"] == "CORRECTION_REQUIRED"

    # Student resubmits replacement document even though form is closed -> 200
    r_resub = client.post(
        f"/api/student/applications/{app_id}/resubmit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"reason": "Updated while closed"}),
            "file_field_ids": ["proof"],
            "comment": "Replaced with PNG",
        },
        files=[("files", ("proof.png", PNG_BYTES, "image/png"))],
    )
    assert r_resub.status_code == 200
    assert r_resub.json()["status"] == "IN_PROGRESS"

    # Office approves application -> 200
    r_approve = client.post(
        f"/api/office/applications/{app_id}/action",
        headers=headers_a,
        json={"action": "APPROVE", "comment": "Approved post-close"},
    )
    assert r_approve.status_code == 200
    assert r_approve.json()["status"] == "APPROVED"
    doc_id = r_approve.json()["documents"][0]["id"]

    # Accessible across student, office, admin, and document download
    assert (
        client.get(
            f"/api/student/applications/{app_id}", headers=student_headers
        ).status_code
        == 200
    )
    assert (
        client.get(
            f"/api/office/applications/{app_id}", headers=headers_a
        ).status_code
        == 200
    )
    assert (
        client.get(
            f"/api/admin/applications/{app_id}", headers=admin_headers
        ).status_code
        == 200
    )
    r_dl = client.get(
        f"/api/documents/{doc_id}/download", headers=student_headers
    )
    assert r_dl.status_code == 200
    assert r_dl.content == PNG_BYTES


def test_health_readiness_probe_and_failure_isolation(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
):
    # Healthy read-only check creates zero files inside UPLOAD_DIR
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    r_ok = client.get("/health")
    assert r_ok.status_code == 200
    assert r_ok.json() == {"status": "ok", "database": "ok", "storage": "ok"}
    assert list(tmp_path.iterdir()) == []

    # DB failure -> 503 with zero leaked exception/connection details
    def _boom_execute(*args, **kwargs):
        raise RuntimeError("postgresql://secret_user:secret_pass@localhost:5432/db crash")

    with monkeypatch.context() as mp:
        mp.setattr(db_session, "execute", _boom_execute)
        r_db_err = client.get("/health")
    assert r_db_err.status_code == 503
    assert r_db_err.json() == {
        "status": "degraded",
        "database": "error",
        "storage": "ok",
    }
    assert "secret_user" not in r_db_err.text
    assert "secret_pass" not in r_db_err.text
    assert "crash" not in r_db_err.text

    # Missing storage directory -> 503 with zero leaked path details
    missing_dir = tmp_path / "missing_uploads_dir"
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(missing_dir))
    r_missing = client.get("/health")
    assert r_missing.status_code == 503
    assert r_missing.json() == {
        "status": "degraded",
        "database": "ok",
        "storage": "error",
    }
    assert str(tmp_path) not in r_missing.text
    assert "missing_uploads_dir" not in r_missing.text

    # Storage path pointing to a regular file -> 503 with zero leaked path details
    regular_file = tmp_path / "regular_upload_file.txt"
    regular_file.write_text("not a dir", encoding="utf-8")
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(regular_file))
    r_file = client.get("/health")
    assert r_file.status_code == 503
    assert r_file.json() == {
        "status": "degraded",
        "database": "ok",
        "storage": "error",
    }
    assert str(tmp_path) not in r_file.text
    assert "regular_upload_file.txt" not in r_file.text


def test_startup_fail_fast_checks(monkeypatch, tmp_path: Path):
    # verify_jwt_secret rejects < 32-byte and whitespace-padded short secrets
    monkeypatch.setattr(settings, "JWT_SECRET", "short-secret")
    with pytest.raises(RuntimeError, match="32"):
        verify_jwt_secret()

    monkeypatch.setattr(settings, "JWT_SECRET", "   " + ("a" * 31) + "   ")
    with pytest.raises(RuntimeError, match="32"):
        verify_jwt_secret()

    monkeypatch.setattr(settings, "JWT_SECRET", "a" * 32)
    verify_jwt_secret()

    monkeypatch.setattr(settings, "JWT_SECRET", "  " + ("b" * 32) + "  ")
    verify_jwt_secret()

    # verify_upload_dir creates a missing nested directory cleanly (no leftover files)
    nested_dir = tmp_path / "nested" / "uploads"
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(nested_dir))
    verify_upload_dir()
    assert nested_dir.is_dir()
    assert list(nested_dir.iterdir()) == []

    # verify_upload_dir raises RuntimeError when pointed at a regular file
    blocking_file = tmp_path / "blocking_file.txt"
    blocking_file.write_text("occupied", encoding="utf-8")
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(blocking_file))
    with pytest.raises(RuntimeError):
        verify_upload_dir()


def test_create_form_handles_null_blank_and_overlong_description(client, office_factory):
    """Blank/null descriptions must normalize to None instead of triggering a 500 TypeError."""
    _, _, office_headers = office_factory(
        name="Description Regression Office",
        office_type="ADMIN_OFFICE",
    )
    base_fields = [{"id": "pdf", "label": "pdf", "type": "file", "required": True}]

    for idx, desc in enumerate((None, "", "   ")):
        r = client.post(
            "/api/forms",
            headers=office_headers,
            json={
                "title": f"Form {idx + 1}",
                "description": desc,
                "fields_schema": base_fields,
                "target_departments": None,
                "target_years": None,
            },
        )
        assert r.status_code == 201, r.text
        assert r.json()["description"] is None

    r_too_long = client.post(
        "/api/forms",
        headers=office_headers,
        json={
            "title": "Overlong Description Form",
            "description": "x" * 2001,
            "fields_schema": base_fields,
        },
    )
    assert r_too_long.status_code == 422
