import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.crypto import decrypt_stored_file
from app.models import Application, ApplicationHistory, Document

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"
PNG_BYTES = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
    b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _publish_form(
    client: TestClient,
    headers: dict[str, str],
    *,
    title: str,
    fields_schema: list[dict],
    nodes: list[dict],
    edges: list[dict],
) -> dict:
    r_create = client.post(
        "/api/forms",
        headers=headers,
        json={"title": title, "fields_schema": fields_schema},
    )
    assert r_create.status_code == 201, r_create.text
    form_id = r_create.json()["id"]

    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers,
        json={"nodes": nodes, "edges": edges},
    )
    assert r_wf.status_code == 200, r_wf.text

    r_pub = client.post(f"/api/forms/{form_id}/publish", headers=headers)
    assert r_pub.status_code == 200, r_pub.text
    return r_pub.json()


def test_text_only_resubmit_preserves_existing_file_and_returns_to_inbox(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    office_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form = _publish_form(
        client,
        headers_a,
        title="Text Resubmit Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "receipt", "label": "Receipt", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "e"},
        ],
    )

    r_sub = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Initial note"}),
            "file_field_ids": ["receipt"],
        },
        files=[("files", ("receipt.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]
    orig_node_id = r_sub.json()["current_node_id"]

    orig_doc = db_session.scalar(
        select(Document).where(Document.application_id == app_id)
    )
    assert orig_doc is not None
    orig_enc_path = tmp_path / orig_doc.stored_uuid_name
    orig_ciphertext = orig_enc_path.read_bytes()

    # Office requests correction -> removed from inbox
    r_corr = client.post(
        f"/api/office/applications/{app_id}/action",
        headers=headers_a,
        json={"action": "REQUEST_CORRECTION", "comment": "Clarify note"},
    )
    assert r_corr.status_code == 200
    assert app_id not in {
        x["id"] for x in client.get("/api/office/inbox", headers=headers_a).json()
    }

    # Student resubmits text only (preserving required file) with padded comment
    r_resub = client.post(
        f"/api/student/applications/{app_id}/resubmit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "  Updated note  "}),
            "comment": "  Fixed typo  ",
        },
    )
    assert r_resub.status_code == 200, r_resub.text
    body = r_resub.json()
    assert body["status"] == "IN_PROGRESS"
    assert body["current_node_id"] == orig_node_id
    assert body["completed_at"] is None
    assert body["answers"] == {"note": "Updated note"}
    assert len(body["documents"]) == 1
    assert body["documents"][0]["original_filename"] == "receipt.pdf"
    assert [h["action"] for h in body["history"]] == [
        "SUBMITTED",
        "CORRECTION_REQUESTED",
        "RESUBMITTED",
    ]
    assert body["history"][2]["comment"] == "Fixed typo"
    assert body["history"][2]["stage_office_id"] is None

    # Original .enc untouched on disk and app returned to requesting office inbox
    assert orig_enc_path.exists()
    assert orig_enc_path.read_bytes() == orig_ciphertext
    assert app_id in {
        x["id"] for x in client.get("/api/office/inbox", headers=headers_a).json()
    }

    # Whitespace-only comment normalizes to None on subsequent correction/resubmit
    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_a,
            json={"action": "REQUEST_CORRECTION", "comment": "Second pass"},
        ).status_code
        == 200
    )
    r_blank = client.post(
        f"/api/student/applications/{app_id}/resubmit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Updated note 2"}),
            "comment": "   ",
        },
    )
    assert r_blank.status_code == 200
    assert r_blank.json()["history"][-1]["comment"] is None


def test_file_replacement_and_post_commit_cleanup(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    office_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form = _publish_form(
        client,
        headers_a,
        title="File Replace Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "receipt", "label": "Receipt", "type": "file", "required": True},
            {"id": "photo", "label": "Photo", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "e"},
        ],
    )

    r_sub = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Two files"}),
            "file_field_ids": ["receipt", "photo"],
        },
        files=[
            ("files", ("old_receipt.pdf", PDF_BYTES, "application/pdf")),
            ("files", ("id_photo.png", PNG_BYTES, "image/png")),
        ],
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]

    docs_before = {
        doc.field_id: doc
        for doc in db_session.scalars(
            select(Document).where(Document.application_id == app_id)
        ).all()
    }
    old_receipt_enc = tmp_path / docs_before["receipt"].stored_uuid_name
    old_photo_enc = tmp_path / docs_before["photo"].stored_uuid_name
    assert old_receipt_enc.exists() and old_photo_enc.exists()

    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_a,
            json={"action": "REQUEST_CORRECTION", "comment": "Upload PNG receipt"},
        ).status_code
        == 200
    )

    # Replace only 'receipt' (PDF -> PNG); keep 'photo' untouched
    r_resub = client.post(
        f"/api/student/applications/{app_id}/resubmit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Replaced receipt"}),
            "file_field_ids": ["receipt"],
        },
        files=[("files", ("new_receipt.png", PNG_BYTES, "image/png"))],
    )
    assert r_resub.status_code == 200, r_resub.text
    docs_resp = {d["field_id"]: d for d in r_resub.json()["documents"]}
    assert docs_resp["receipt"]["original_filename"] == "new_receipt.png"
    assert docs_resp["receipt"]["mime_type"] == "image/png"
    assert docs_resp["receipt"]["file_size"] == len(PNG_BYTES)
    assert docs_resp["photo"]["original_filename"] == "id_photo.png"

    # Old superseded .enc deleted from tmp_path; untouched photo .enc preserved; new .enc decrypts to PNG_BYTES
    assert not old_receipt_enc.exists()
    assert old_photo_enc.exists()
    assert len(list(tmp_path.glob("*.enc"))) == 2

    db_session.expire_all()
    new_receipt_doc = db_session.scalar(
        select(Document).where(
            Document.application_id == app_id, Document.field_id == "receipt"
        )
    )
    assert new_receipt_doc is not None
    assert (tmp_path / new_receipt_doc.stored_uuid_name).exists()
    assert (
        decrypt_stored_file(
            new_receipt_doc.stored_uuid_name,
            new_receipt_doc.encrypted_dek,
            new_receipt_doc.file_nonce,
        )
        == PNG_BYTES
    )


def test_resubmit_updated_answers_drive_downstream_dag_routing(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    office_a, _, headers_a = dept_office_bundle
    office_b, _, _ = second_office_bundle
    _, student_headers = student_bundle

    # DAG: START -> Office A -> (Office B if amount >= 1000, else END), Office B -> END
    form = _publish_form(
        client,
        headers_a,
        title="Amount Reroute Form",
        fields_schema=[
            {"id": "amount", "label": "Amount", "type": "number", "required": True}
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "stage_a", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "stage_b", "node_type": "OFFICE", "office_id": office_b.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "stage_a"},
            {
                "source_client_id": "stage_a",
                "target_client_id": "stage_b",
                "priority": 1,
                "condition": {"field": "amount", "op": ">=", "value": 1000},
            },
            {"source_client_id": "stage_a", "target_client_id": "e"},
            {"source_client_id": "stage_b", "target_client_id": "e"},
        ],
    )

    app_id = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"amount": 500})},
    ).json()["id"]

    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_a,
            json={"action": "REQUEST_CORRECTION", "comment": "Check invoice total"},
        ).status_code
        == 200
    )

    r_resub = client.post(
        f"/api/student/applications/{app_id}/resubmit",
        headers=student_headers,
        data={"answers_json": json.dumps({"amount": 1500})},
    )
    assert r_resub.status_code == 200
    assert r_resub.json()["answers"] == {"amount": 1500}

    r_approve = client.post(
        f"/api/office/applications/{app_id}/action",
        headers=headers_a,
        json={"action": "APPROVE"},
    )
    assert r_approve.status_code == 200
    approved_body = r_approve.json()
    assert approved_body["status"] == "IN_PROGRESS"
    assert approved_body["current_office_id"] == office_b.id


def test_resubmit_rollback_safety_on_file_replacement(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    office_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form = _publish_form(
        client,
        headers_a,
        title="Rollback Resubmit Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "receipt", "label": "Receipt", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "e"},
        ],
    )

    app_id = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Original"}),
            "file_field_ids": ["receipt"],
        },
        files=[("files", ("orig.pdf", PDF_BYTES, "application/pdf"))],
    ).json()["id"]

    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_a,
            json={"action": "REQUEST_CORRECTION", "comment": "Replace file"},
        ).status_code
        == 200
    )

    orig_doc = db_session.scalar(
        select(Document).where(Document.application_id == app_id)
    )
    orig_doc_id = orig_doc.id
    orig_enc_name = orig_doc.stored_uuid_name

    def _boom_commit():
        # Both old and newly written .enc exist on disk right before commit fails
        assert len(list(tmp_path.glob("*.enc"))) == 2
        raise RuntimeError("Simulated commit failure")

    with monkeypatch.context() as mp:
        mp.setattr(db_session, "commit", _boom_commit)
        with pytest.raises(RuntimeError, match="Simulated commit failure"):
            client.post(
                f"/api/student/applications/{app_id}/resubmit",
                headers=student_headers,
                data={
                    "answers_json": json.dumps({"note": "Updated"}),
                    "file_field_ids": ["receipt"],
                },
                files=[("files", ("replacement.png", PNG_BYTES, "image/png"))],
            )

    remaining_enc = list(tmp_path.glob("*.enc"))
    assert remaining_enc == [tmp_path / orig_enc_name]
    assert (
        decrypt_stored_file(
            orig_enc_name, orig_doc.encrypted_dek, orig_doc.file_nonce
        )
        == PDF_BYTES
    )

    db_session.expire_all()
    app_row = db_session.scalar(select(Application).where(Application.id == app_id))
    assert app_row.status == "CORRECTION_REQUIRED"
    assert app_row.answers == {"note": "Original"}

    db_docs = list(
        db_session.scalars(
            select(Document).where(Document.application_id == app_id)
        ).all()
    )
    assert len(db_docs) == 1
    assert db_docs[0].id == orig_doc_id
    assert db_docs[0].stored_uuid_name == orig_enc_name
    assert db_docs[0].mime_type == "application/pdf"

    resubmit_hist = db_session.scalar(
        select(func.count())
        .select_from(ApplicationHistory)
        .where(
            ApplicationHistory.application_id == app_id,
            ApplicationHistory.action == "RESUBMITTED",
        )
    )
    assert resubmit_hist == 0


def test_resubmit_issues_for_update_row_lock(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    student_bundle,
):
    office_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form = _publish_form(
        client,
        headers_a,
        title="Row Lock Resubmit Form",
        fields_schema=[{"id": "note", "label": "Note", "type": "text", "required": True}],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "e"},
        ],
    )
    app_id = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"note": "First"})},
    ).json()["id"]

    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_a,
            json={"action": "REQUEST_CORRECTION", "comment": "Fix"},
        ).status_code
        == 200
    )

    db_session.expire_all()
    conn = db_session.connection()
    executed_sql: list[str] = []

    def _on_sql(conn, cursor, statement, parameters, context, executemany):
        executed_sql.append(statement)

    event.listen(conn, "before_cursor_execute", _on_sql)
    try:
        resp = client.post(
            f"/api/student/applications/{app_id}/resubmit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": "Second"})},
        )
    finally:
        event.remove(conn, "before_cursor_execute", _on_sql)

    assert resp.status_code == 200
    assert any("FOR UPDATE" in sql.upper() for sql in executed_sql)


def test_resubmit_security_conflicts_and_validation(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    admin_headers: dict[str, str],
    student_factory,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    office_a, _, headers_a = dept_office_bundle
    _, headers_stu_a = student_factory(department_id=office_a.id, academic_year=2)
    _, headers_stu_b = student_factory(department_id=office_a.id, academic_year=2)

    form = _publish_form(
        client,
        headers_a,
        title="Guard Resubmit Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "doc", "label": "Doc", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "e"},
        ],
    )

    def _submit_one(note: str) -> int:
        r = client.post(
            f"/api/student/forms/{form['id']}/submit",
            headers=headers_stu_a,
            data={
                "answers_json": json.dumps({"note": note}),
                "file_field_ids": ["doc"],
            },
            files=[("files", ("doc.pdf", PDF_BYTES, "application/pdf"))],
        )
        assert r.status_code == 201
        return r.json()["id"]

    app_in_prog_id = _submit_one("In progress")
    app_corr_id = _submit_one("Needs corr")
    app_approved_id = _submit_one("Approve me")
    app_rejected_id = _submit_one("Reject me")

    assert (
        client.post(
            f"/api/office/applications/{app_corr_id}/action",
            headers=headers_a,
            json={"action": "REQUEST_CORRECTION", "comment": "Fix"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/office/applications/{app_approved_id}/action",
            headers=headers_a,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/office/applications/{app_rejected_id}/action",
            headers=headers_a,
            json={"action": "REJECT", "comment": "No"},
        ).status_code
        == 200
    )

    # Student B blocked on Student A's CORRECTION_REQUIRED and IN_PROGRESS -> 403
    for target_id in (app_corr_id, app_in_prog_id):
        assert (
            client.post(
                f"/api/student/applications/{target_id}/resubmit",
                headers=headers_stu_b,
                data={"answers_json": json.dumps({"note": "Hijack"})},
            ).status_code
            == 403
        )

    # Student A on IN_PROGRESS, APPROVED, REJECTED -> 409 with zero DB side effects
    for non_corr_id, expected_status, expected_note in (
        (app_in_prog_id, "IN_PROGRESS", "In progress"),
        (app_approved_id, "APPROVED", "Approve me"),
        (app_rejected_id, "REJECTED", "Reject me"),
    ):
        hist_before = db_session.scalar(
            select(func.count())
            .select_from(ApplicationHistory)
            .where(ApplicationHistory.application_id == non_corr_id)
        )
        r_409 = client.post(
            f"/api/student/applications/{non_corr_id}/resubmit",
            headers=headers_stu_a,
            data={"answers_json": json.dumps({"note": "Mutate"})},
        )
        assert r_409.status_code == 409
        db_session.expire_all()
        row = db_session.get(Application, non_corr_id)
        assert row.status == expected_status
        assert row.answers == {"note": expected_note}
        hist_after = db_session.scalar(
            select(func.count())
            .select_from(ApplicationHistory)
            .where(ApplicationHistory.application_id == non_corr_id)
        )
        assert hist_after == hist_before

    # Nonexistent ID -> 404
    assert (
        client.post(
            "/api/student/applications/9999999/resubmit",
            headers=headers_stu_a,
            data={"answers_json": json.dumps({"note": "Missing"})},
        ).status_code
        == 404
    )

    # OFFICE and ADMIN -> 403
    for role_headers in (headers_a, admin_headers):
        assert (
            client.post(
                f"/api/student/applications/{app_corr_id}/resubmit",
                headers=role_headers,
                data={"answers_json": json.dumps({"note": "Role block"})},
            ).status_code
            == 403
        )

    enc_count_before = len(list(tmp_path.glob("*.enc")))

    # Invalid answers -> 400
    for bad_json in ("{bad", json.dumps({"extra": "x"}), json.dumps({"note": "   "})):
        assert (
            client.post(
                f"/api/student/applications/{app_corr_id}/resubmit",
                headers=headers_stu_a,
                data={"answers_json": bad_json},
            ).status_code
            == 400
        )

    # Forged magic bytes -> 415
    assert (
        client.post(
            f"/api/student/applications/{app_corr_id}/resubmit",
            headers=headers_stu_a,
            data={"answers_json": json.dumps({"note": "Valid"}), "file_field_ids": ["doc"]},
            files=[("files", ("fake.pdf", b"plain text", "application/pdf"))],
        ).status_code
        == 415
    )

    # Oversized file -> 413
    oversized = PDF_BYTES + (b"0" * (settings.MAX_FILE_SIZE_BYTES + 1 - len(PDF_BYTES)))
    assert (
        client.post(
            f"/api/student/applications/{app_corr_id}/resubmit",
            headers=headers_stu_a,
            data={"answers_json": json.dumps({"note": "Valid"}), "file_field_ids": ["doc"]},
            files=[("files", ("big.pdf", oversized, "application/pdf"))],
        ).status_code
        == 413
    )

    # Mismatched file_field_ids / files -> 400
    assert (
        client.post(
            f"/api/student/applications/{app_corr_id}/resubmit",
            headers=headers_stu_a,
            data={"answers_json": json.dumps({"note": "Valid"}), "file_field_ids": ["doc"]},
        ).status_code
        == 400
    )

    # Comment > 2000 chars -> 422
    assert (
        client.post(
            f"/api/student/applications/{app_corr_id}/resubmit",
            headers=headers_stu_a,
            data={
                "answers_json": json.dumps({"note": "Valid"}),
                "comment": "a" * 2001,
            },
        ).status_code
        == 422
    )

    # No orphan .enc files created by failed validations
    assert len(list(tmp_path.glob("*.enc"))) == enc_count_before
