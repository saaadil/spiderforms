import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.config import settings
from app.crypto import decrypt_stored_file
from app.database import engine
from app.models import Application, Document, Form, Office
from app.routers.applications_router import (
    _load_application_detail,
    _serialize_application_detail,
    _serialize_application_summary,
)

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
    target_departments: list[int] | None = None,
    target_years: list[int] | None = None,
) -> int:
    r_create = client.post(
        "/api/forms",
        headers=headers,
        json={
            "title": title,
            "fields_schema": fields_schema,
            "target_departments": target_departments,
            "target_years": target_years,
        },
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
    return form_id


def test_submit_happy_path_pdf_png_encryption_and_zero_n1(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    student, student_headers = student_bundle

    fields = [
        {"id": "reason", "label": "Reason", "type": "textarea", "required": True},
        {"id": "amount", "label": "Amount", "type": "number", "required": True},
        {
            "id": "category",
            "label": "Category",
            "type": "select",
            "required": True,
            "options": ["Travel", "Lab"],
        },
        {"id": "urgent", "label": "Urgent", "type": "checkbox", "required": True},
        {"id": "event_date", "label": "Event Date", "type": "date", "required": True},
        {"id": "optional_note", "label": "Optional Note", "type": "text", "required": False},
        {"id": "receipt_pdf", "label": "Receipt PDF", "type": "file", "required": True},
        {"id": "photo_png", "label": "Photo PNG", "type": "file", "required": True},
    ]
    form_id = _publish_form(
        client,
        headers_a,
        title="Reimbursement Form",
        fields_schema=fields,
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o1", "node_type": "OFFICE", "office_id": dept_b.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "o1"},
            {"source_client_id": "o1", "target_client_id": "e"},
        ],
        target_departments=[dept_a.id],
        target_years=[2],
    )

    resp = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps(
                {
                    "reason": "  Conference travel  ",
                    "amount": 1500.5,
                    "category": "Travel",
                    "urgent": True,
                    "event_date": " 2026-12-11 ",
                    "optional_note": "   ",
                }
            ),
            "file_field_ids": ["receipt_pdf", "photo_png"],
        },
        files=[
            ("files", ("../../my (receipt).pdf", PDF_BYTES, "application/pdf")),
            ("files", ("badge.png", PNG_BYTES, "image/png")),
        ],
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()

    assert body["form_id"] == form_id
    assert body["form_title"] == "Reimbursement Form"
    assert body["student_id"] == student.id
    assert body["student_roll_number"] == student.roll_number
    assert body["student_name"] == student.full_name
    assert body["status"] == "IN_PROGRESS"
    assert body["current_node_id"] is not None
    assert body["current_office_id"] == dept_b.id
    assert body["current_office_name"] == dept_b.name
    assert body["completed_at"] is None
    assert body["answers"] == {
        "reason": "Conference travel",
        "amount": 1500.5,
        "category": "Travel",
        "urgent": True,
        "event_date": "2026-12-11",
    }
    assert "optional_note" not in body["answers"]

    # Documents metadata returned without sensitive crypto fields
    assert len(body["documents"]) == 2
    docs_by_field = {d["field_id"]: d for d in body["documents"]}
    assert docs_by_field["receipt_pdf"]["original_filename"] == "my _receipt_.pdf"
    assert docs_by_field["receipt_pdf"]["mime_type"] == "application/pdf"
    assert docs_by_field["receipt_pdf"]["file_size"] == len(PDF_BYTES)
    assert docs_by_field["photo_png"]["mime_type"] == "image/png"
    assert docs_by_field["photo_png"]["file_size"] == len(PNG_BYTES)
    for d in body["documents"]:
        assert "stored_uuid_name" not in d
        assert "encrypted_dek" not in d
        assert "file_nonce" not in d

    # SUBMITTED history entry logged
    assert len(body["history"]) == 1
    hist = body["history"][0]
    assert hist["action"] == "SUBMITTED"
    assert hist["actor_user_id"] == student.id
    assert hist["actor_name"] == student.full_name
    assert hist["stage_office_id"] is None
    assert hist["stage_office_name"] is None
    assert hist["comment"] is None

    # Verify .enc files exist in tmp_path, ciphertext != plaintext, and decrypts cleanly
    enc_files = list(tmp_path.glob("*.enc"))
    assert len(enc_files) == 2

    db_docs = list(
        db_session.scalars(
            select(Document)
            .where(Document.application_id == body["id"])
            .order_by(Document.id.asc())
        ).all()
    )
    assert len(db_docs) == 2
    expected_bytes = {"receipt_pdf": PDF_BYTES, "photo_png": PNG_BYTES}
    for doc in db_docs:
        enc_path = tmp_path / doc.stored_uuid_name
        assert enc_path.exists()
        assert enc_path.read_bytes() != expected_bytes[doc.field_id]
        assert (
            decrypt_stored_file(doc.stored_uuid_name, doc.encrypted_dek, doc.file_nonce)
            == expected_bytes[doc.field_id]
        )

    # Verify pure serializers perform zero extra DB queries after _load_application_detail
    db_session.expire_all()
    loaded = _load_application_detail(db_session, body["id"])
    assert loaded is not None

    executed_sql: list[str] = []

    def _on_sql(conn, cursor, statement, parameters, context, executemany):
        executed_sql.append(statement)

    event.listen(engine, "before_cursor_execute", _on_sql)
    try:
        summary = _serialize_application_summary(loaded)
        detail = _serialize_application_detail(loaded)
    finally:
        event.remove(engine, "before_cursor_execute", _on_sql)

    assert executed_sql == []
    assert summary.id == body["id"]
    assert detail.id == body["id"]


def test_conditional_dag_branching_and_direct_auto_approval(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
    admin_office_bundle,
    office_factory,
    student_factory,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    admin_off, _, _ = admin_office_bundle
    fallback_off, _, _ = office_factory(office_type="ADMIN_OFFICE")
    _, student_y2_headers = student_factory(department_id=dept_a.id, academic_year=2)
    _, student_y4_headers = student_factory(department_id=dept_a.id, academic_year=4)

    fields = [
        {"id": "amount", "label": "Amount", "type": "number", "required": True},
        {"id": "optional_tag", "label": "Tag", "type": "text", "required": False},
        {"id": "auto_ok", "label": "Auto Approve", "type": "checkbox", "required": True},
    ]
    form_id = _publish_form(
        client,
        headers_a,
        title="Branching Form",
        fields_schema=fields,
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "high_amt", "node_type": "OFFICE", "office_id": admin_off.id},
            {"client_id": "tag_branch", "node_type": "OFFICE", "office_id": dept_b.id},
            {"client_id": "year4_branch", "node_type": "OFFICE", "office_id": dept_a.id},
            {
                "client_id": "fallback_node",
                "node_type": "OFFICE",
                "office_id": fallback_off.id,
            },
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {
                "source_client_id": "s",
                "target_client_id": "e",
                "priority": 0,
                "condition": {"field": "auto_ok", "op": "==", "value": True},
            },
            {
                "source_client_id": "s",
                "target_client_id": "high_amt",
                "priority": 1,
                "condition": {"field": "amount", "op": ">=", "value": 1000},
            },
            {
                "source_client_id": "s",
                "target_client_id": "tag_branch",
                "priority": 2,
                "condition": {"field": "optional_tag", "op": "!=", "value": "skip"},
            },
            {
                "source_client_id": "s",
                "target_client_id": "year4_branch",
                "priority": 3,
                "condition": {"field": "student.academic_year", "op": "==", "value": 4},
            },
            {"source_client_id": "s", "target_client_id": "fallback_node"},
            {"source_client_id": "high_amt", "target_client_id": "e"},
            {"source_client_id": "tag_branch", "target_client_id": "e"},
            {"source_client_id": "year4_branch", "target_client_id": "e"},
            {"source_client_id": "fallback_node", "target_client_id": "e"},
        ],
    )

    detail = client.get(f"/api/forms/{form_id}", headers=headers_a).json()
    node_id_by_office = {
        n["office_id"]: n["id"] for n in detail["nodes"] if n["node_type"] == "OFFICE"
    }

    # 1. Matched condition branch (amount >= 1000 -> high_amt / admin_off)
    r1 = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_y2_headers,
        data={"answers_json": json.dumps({"amount": 1500, "auto_ok": False})},
    )
    assert r1.status_code == 201
    assert r1.json()["status"] == "IN_PROGRESS"
    assert r1.json()["current_office_id"] == admin_off.id
    assert r1.json()["current_node_id"] == node_id_by_office[admin_off.id]

    # 2. Optional field present ('keep' != 'skip') -> tag_branch / dept_b
    r_tag = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_y2_headers,
        data={
            "answers_json": json.dumps(
                {"amount": 100, "optional_tag": "keep", "auto_ok": False}
            )
        },
    )
    assert r_tag.status_code == 201
    assert r_tag.json()["current_office_id"] == dept_b.id
    assert r_tag.json()["current_node_id"] == node_id_by_office[dept_b.id]

    # 3. Optional field omitted does NOT trigger 'optional_tag != "skip"', falls through to student.academic_year == 4
    r2 = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_y4_headers,
        data={"answers_json": json.dumps({"amount": 100, "auto_ok": False})},
    )
    assert r2.status_code == 201
    assert r2.json()["current_office_id"] == dept_a.id
    assert r2.json()["current_node_id"] == node_id_by_office[dept_a.id]

    # 4. Fallback branch when year != 4 and optional_tag omitted -> fallback_node / fallback_off
    r3 = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_y2_headers,
        data={"answers_json": json.dumps({"amount": 100, "auto_ok": False})},
    )
    assert r3.status_code == 201
    assert r3.json()["current_office_id"] == fallback_off.id
    assert r3.json()["current_node_id"] == node_id_by_office[fallback_off.id]

    # 5. Direct START -> END auto-approval
    r4 = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_y2_headers,
        data={"answers_json": json.dumps({"amount": 100, "auto_ok": True})},
    )
    assert r4.status_code == 201
    d4 = r4.json()
    assert d4["status"] == "APPROVED"
    assert d4["current_node_id"] is None
    assert d4["current_office_id"] is None
    assert d4["current_office_name"] is None
    assert d4["completed_at"] is not None


def test_falsy_valid_answers_zero_and_false_accepted(
    client: TestClient,
    dept_office_bundle,
    student_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form_id = _publish_form(
        client,
        headers_a,
        title="Falsy Values Form",
        fields_schema=[
            {"id": "count", "label": "Count", "type": "number", "required": True},
            {"id": "balance", "label": "Balance", "type": "number", "required": True},
            {"id": "agreed", "label": "Agreed", "type": "checkbox", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o1", "node_type": "OFFICE", "office_id": dept_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "o1"},
            {"source_client_id": "o1", "target_client_id": "e"},
        ],
    )

    resp = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps(
                {"count": 0, "balance": 0.0, "agreed": False}
            )
        },
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["answers"] == {"count": 0, "balance": 0.0, "agreed": False}


def test_submit_visibility_eligibility_and_rbac(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    second_office_bundle,
    admin_headers: dict[str, str],
    student_bundle,
):
    dept_a, office_user_a, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    _, student_headers = student_bundle  # dept_a, year 2

    fields = [{"id": "note", "label": "Note", "type": "text", "required": True}]
    nodes = [
        {"client_id": "s", "node_type": "START"},
        {"client_id": "o1", "node_type": "OFFICE", "office_id": dept_a.id},
        {"client_id": "e", "node_type": "END"},
    ]
    edges = [
        {"source_client_id": "s", "target_client_id": "o1"},
        {"source_client_id": "o1", "target_client_id": "e"},
    ]

    # Draft form -> 404
    draft_id = client.post(
        "/api/forms",
        headers=headers_a,
        json={"title": "Draft", "fields_schema": fields},
    ).json()["id"]
    assert (
        client.post(
            f"/api/student/forms/{draft_id}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": "hi"})},
        ).status_code
        == 404
    )

    # Published form with wrong department -> 403
    wrong_dept_id = _publish_form(
        client,
        headers_a,
        title="Wrong Dept",
        fields_schema=fields,
        nodes=nodes,
        edges=edges,
        target_departments=[dept_b.id],
    )
    assert (
        client.post(
            f"/api/student/forms/{wrong_dept_id}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": "hi"})},
        ).status_code
        == 403
    )

    # Published form with wrong year -> 403
    wrong_year_id = _publish_form(
        client,
        headers_a,
        title="Wrong Year",
        fields_schema=fields,
        nodes=nodes,
        edges=edges,
        target_years=[4],
    )
    assert (
        client.post(
            f"/api/student/forms/{wrong_year_id}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": "hi"})},
        ).status_code
        == 403
    )

    # Non-student roles calling submit -> 403
    eligible_id = _publish_form(
        client,
        headers_a,
        title="Eligible",
        fields_schema=fields,
        nodes=nodes,
        edges=edges,
    )
    for role_headers in (headers_a, admin_headers):
        assert (
            client.post(
                f"/api/student/forms/{eligible_id}/submit",
                headers=role_headers,
                data={"answers_json": json.dumps({"note": "hi"})},
            ).status_code
            == 403
        )

    # Deactivated issuing office -> 404
    db_session.get(Office, dept_a.id).is_active = False
    db_session.commit()
    assert (
        client.post(
            f"/api/student/forms/{eligible_id}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": "hi"})},
        ).status_code
        == 404
    )


def test_submit_answer_validation_errors(
    client: TestClient,
    dept_office_bundle,
    student_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form_id = _publish_form(
        client,
        headers_a,
        title="Validation Form",
        fields_schema=[
            {"id": "num", "label": "Num", "type": "number", "required": True},
            {
                "id": "choice",
                "label": "Choice",
                "type": "select",
                "required": True,
                "options": ["A", "B"],
            },
            {"id": "when", "label": "When", "type": "date", "required": True},
            {"id": "flag", "label": "Flag", "type": "checkbox", "required": True},
            {"id": "doc", "label": "Doc", "type": "file", "required": False},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o1", "node_type": "OFFICE", "office_id": dept_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "o1"},
            {"source_client_id": "o1", "target_client_id": "e"},
        ],
    )

    valid_base = {
        "num": 10,
        "choice": "A",
        "when": "2026-12-11",
        "flag": True,
    }

    bad_raw_jsons = [
        "{not-json",
        "[]",
        '"just-a-string"',
        json.dumps({**valid_base, "num": float("nan")}),
        json.dumps({**valid_base, "extra": "unknown"}),
        json.dumps({**valid_base, "doc": "spoof.pdf"}),
        json.dumps({"choice": "A", "when": "2026-12-11", "flag": True}),  # missing required num
        json.dumps({**valid_base, "num": True}),  # bool for number
        json.dumps({**valid_base, "choice": "C"}),  # invalid select option
        json.dumps({**valid_base, "when": "20261211"}),  # compact ISO date
        json.dumps({**valid_base, "when": "2026-02-30"}),  # invalid calendar date
    ]

    for payload_str in bad_raw_jsons:
        resp = client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=student_headers,
            data={"answers_json": payload_str},
        )
        assert resp.status_code == 400, f"Expected 400 for {payload_str}, got {resp.status_code}: {resp.text}"


def test_submit_upload_security_validations(
    client: TestClient,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    dept_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form_id = _publish_form(
        client,
        headers_a,
        title="Upload Security Form",
        fields_schema=[
            {"id": "title", "label": "Title", "type": "text", "required": True},
            {"id": "req_doc", "label": "Required Doc", "type": "file", "required": True},
            {"id": "opt_doc", "label": "Optional Doc", "type": "file", "required": False},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o1", "node_type": "OFFICE", "office_id": dept_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "o1"},
            {"source_client_id": "o1", "target_client_id": "e"},
        ],
    )
    valid_answers = json.dumps({"title": "Document check"})

    # 1. Spoofed .pdf containing plain text -> 415
    r_spoof = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": valid_answers, "file_field_ids": ["req_doc"]},
        files=[("files", ("fake.pdf", b"not actually a pdf file", "application/pdf"))],
    )
    assert r_spoof.status_code == 415

    # 2. Empty file -> 400
    r_empty = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": valid_answers, "file_field_ids": ["req_doc"]},
        files=[("files", ("empty.pdf", b"", "application/pdf"))],
    )
    assert r_empty.status_code == 400

    # 3. >5 MB file -> 413
    oversized = PDF_BYTES + (b"0" * (settings.MAX_FILE_SIZE_BYTES + 1 - len(PDF_BYTES)))
    r_big = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": valid_answers, "file_field_ids": ["req_doc"]},
        files=[("files", ("big.pdf", oversized, "application/pdf"))],
    )
    assert r_big.status_code == 413

    # 4. Missing required file -> 400
    r_missing = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": valid_answers},
    )
    assert r_missing.status_code == 400

    # 5. Duplicate file_field_ids -> 400
    r_dup = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": valid_answers, "file_field_ids": ["req_doc", "req_doc"]},
        files=[
            ("files", ("a.pdf", PDF_BYTES, "application/pdf")),
            ("files", ("b.pdf", PDF_BYTES, "application/pdf")),
        ],
    )
    assert r_dup.status_code == 400

    # 6. Mismatched file count -> 400
    r_mismatch = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": valid_answers, "file_field_ids": ["req_doc", "opt_doc"]},
        files=[("files", ("a.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_mismatch.status_code == 400

    # Zero .enc files written when validation rejects
    assert list(tmp_path.glob("*.enc")) == []


def test_submit_rollback_cleans_up_written_enc_files(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    dept_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form_id = _publish_form(
        client,
        headers_a,
        title="Rollback Cleanup Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "doc1", "label": "Doc 1", "type": "file", "required": True},
            {"id": "doc2", "label": "Doc 2", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o1", "node_type": "OFFICE", "office_id": dept_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "o1"},
            {"source_client_id": "o1", "target_client_id": "e"},
        ],
    )

    def _boom_commit():
        assert len(list(tmp_path.glob("*.enc"))) == 2
        raise RuntimeError("Simulated DB commit failure")

    monkeypatch.setattr(db_session, "commit", _boom_commit)

    with pytest.raises(RuntimeError, match="Simulated DB commit failure"):
        client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=student_headers,
            data={
                "answers_json": json.dumps({"note": "rollback test"}),
                "file_field_ids": ["doc1", "doc2"],
            },
            files=[
                ("files", ("doc1.pdf", PDF_BYTES, "application/pdf")),
                ("files", ("doc2.png", PNG_BYTES, "image/png")),
            ],
        )

    assert list(tmp_path.glob("*.enc")) == []
    assert list(tmp_path.iterdir()) == []
    assert (
        db_session.scalar(select(Application).where(Application.form_id == form_id))
        is None
    )
