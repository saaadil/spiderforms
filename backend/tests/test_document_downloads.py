import json
from pathlib import Path
import urllib.parse
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.auth import hash_password
from app.config import settings
from app.models import Document, User
from tests.conftest import auth_headers_for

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


def test_authorized_downloads_security_headers_and_cors(
    client: TestClient,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    second_office_bundle,
    admin_office_bundle,
    admin_headers: dict[str, str],
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    office_a, _, headers_a = dept_office_bundle
    office_b, _, headers_b = second_office_bundle
    office_c, _, headers_c = admin_office_bundle
    _, student_headers = student_bundle

    # Issued by office_a, DAG: office_b -> office_c -> END
    form = _publish_form(
        client,
        headers_a,
        title="Download Auth Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "doc_pdf", "label": "PDF", "type": "file", "required": True},
            {"id": "doc_png", "label": "PNG", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_b.id},
            {"client_id": "st2", "node_type": "OFFICE", "office_id": office_c.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "st2"},
            {"source_client_id": "st2", "target_client_id": "e"},
        ],
    )

    r_sub = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Files attached"}),
            "file_field_ids": ["doc_pdf", "doc_png"],
        },
        files=[
            ("files", ("receipt.pdf", PDF_BYTES, "application/pdf")),
            ("files", ("photo.png", PNG_BYTES, "image/png")),
        ],
    )
    assert r_sub.status_code == 201
    app_data = r_sub.json()
    docs = {d["field_id"]: d["id"] for d in app_data["documents"]}
    pdf_id = docs["doc_pdf"]
    png_id = docs["doc_png"]

    # Student downloads PDF (default inline=false -> attachment)
    r_stu_pdf = client.get(
        f"/api/documents/{pdf_id}/download", headers=student_headers
    )
    assert r_stu_pdf.status_code == 200
    assert r_stu_pdf.content == PDF_BYTES
    assert r_stu_pdf.headers["content-type"] == "application/pdf"
    assert r_stu_pdf.headers["content-disposition"].startswith("attachment;")
    assert r_stu_pdf.headers["cache-control"] == "private, no-store"
    assert r_stu_pdf.headers["x-content-type-options"] == "nosniff"

    # Student previews PNG (inline=true -> inline)
    r_stu_png = client.get(
        f"/api/documents/{png_id}/download?inline=true", headers=student_headers
    )
    assert r_stu_png.status_code == 200
    assert r_stu_png.content == PNG_BYTES
    assert r_stu_png.headers["content-type"] == "image/png"
    assert r_stu_png.headers["content-disposition"].startswith("inline;")
    assert r_stu_png.headers["cache-control"] == "private, no-store"
    assert r_stu_png.headers["x-content-type-options"] == "nosniff"

    # OFFICE visibility paths: issuer (office_a) and current stage (office_b)
    for off_headers in (headers_a, headers_b):
        r_off = client.get(f"/api/documents/{pdf_id}/download", headers=off_headers)
        assert r_off.status_code == 200
        assert r_off.content == PDF_BYTES

    # Advance from office_b -> office_c, then past stage actor (office_b) still downloads
    assert (
        client.post(
            f"/api/office/applications/{app_data['id']}/action",
            headers=headers_b,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )
    for off_headers in (headers_b, headers_c):
        r_off = client.get(f"/api/documents/{pdf_id}/download", headers=off_headers)
        assert r_off.status_code == 200
        assert r_off.content == PDF_BYTES

    # ADMIN download -> 200
    r_admin = client.get(f"/api/documents/{pdf_id}/download", headers=admin_headers)
    assert r_admin.status_code == 200
    assert r_admin.content == PDF_BYTES

    # Cross-origin GET exposes Content-Disposition
    allowed_origin = settings.CORS_ORIGINS[0]
    r_cors = client.get(
        f"/api/documents/{pdf_id}/download",
        headers={**student_headers, "Origin": allowed_origin},
    )
    assert r_cors.status_code == 200
    assert r_cors.headers.get("access-control-allow-origin") == allowed_origin
    assert "Content-Disposition" in (
        r_cors.headers.get("access-control-expose-headers") or ""
    )


def test_header_injection_filename_sanitization_and_unsafe_inline_fallback(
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
        title="Filename Hardening Form",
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
    r_sub = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Check filename"}),
            "file_field_ids": ["doc"],
        },
        files=[("files", ("normal.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    doc_id = r_sub.json()["documents"][0]["id"]
    doc_row = db_session.get(Document, doc_id)

    # 1. Header injection attempt with CR/LF, quotes, and backslash
    for injected_name in (
        '\r\nX-Injected: pwned; "bad"\\name.pdf',
        '\r\nX-Injected: pwned; "bad"name.pdf',
    ):
        doc_row.original_filename = injected_name
        db_session.commit()
        r_inj = client.get(
            f"/api/documents/{doc_id}/download", headers=student_headers
        )
        assert r_inj.status_code == 200
        assert "x-injected" not in {k.lower() for k in r_inj.headers}
        disp = r_inj.headers["content-disposition"]
        assert "\r" not in disp and "\n" not in disp

    # 2. Pure non-ASCII filename with extension -> clean ASCII fallback + UTF-8 filename*
    doc_row.original_filename = "रसीद.pdf"
    db_session.commit()
    r_hindi_pdf = client.get(
        f"/api/documents/{doc_id}/download", headers=student_headers
    )
    assert r_hindi_pdf.status_code == 200
    disp_pdf = r_hindi_pdf.headers["content-disposition"]
    expected_enc_pdf = urllib.parse.quote("रसीद.pdf", safe="")
    assert 'filename="____.pdf"' in disp_pdf
    assert f"filename*=UTF-8''{expected_enc_pdf}" in disp_pdf

    # 3. Pure non-ASCII filename without extension -> fallback to "document"
    doc_row.original_filename = "रसीद"
    db_session.commit()
    r_hindi_bare = client.get(
        f"/api/documents/{doc_id}/download", headers=student_headers
    )
    assert r_hindi_bare.status_code == 200
    disp_bare = r_hindi_bare.headers["content-disposition"]
    expected_enc_bare = urllib.parse.quote("रसीद", safe="")
    assert 'filename="document"' in disp_bare
    assert f"filename*=UTF-8''{expected_enc_bare}" in disp_bare

    # 4. Unsafe MIME type ("text/html") with ?inline=true forces attachment
    doc_row.original_filename = "page.html"
    doc_row.mime_type = "text/html"
    db_session.commit()
    r_html = client.get(
        f"/api/documents/{doc_id}/download?inline=true", headers=student_headers
    )
    assert r_html.status_code == 200
    assert r_html.headers["content-disposition"].startswith("attachment;")
    assert "inline;" not in r_html.headers["content-disposition"]
    assert r_html.headers["x-content-type-options"] == "nosniff"


def test_download_rbac_idor_and_not_found(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    second_office_bundle,
    admin_office_bundle,
    admin_headers: dict[str, str],
    student_factory,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    office_a, _, headers_a = dept_office_bundle
    office_downstream, _, headers_downstream = second_office_bundle
    _, _, headers_unrelated = admin_office_bundle
    _, headers_stu_a = student_factory(department_id=office_a.id, academic_year=2)
    _, headers_stu_b = student_factory(department_id=office_a.id, academic_year=2)

    # Form issued by office_a, DAG: office_a -> office_downstream -> END
    form = _publish_form(
        client,
        headers_a,
        title="RBAC Download Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "doc", "label": "Doc", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_a.id},
            {
                "client_id": "st2",
                "node_type": "OFFICE",
                "office_id": office_downstream.id,
            },
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "st2"},
            {"source_client_id": "st2", "target_client_id": "e"},
        ],
    )
    r_sub = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=headers_stu_a,
        data={
            "answers_json": json.dumps({"note": "Private doc"}),
            "file_field_ids": ["doc"],
        },
        files=[("files", ("private.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    doc_id = r_sub.json()["documents"][0]["id"]

    # Student B -> 403
    assert (
        client.get(
            f"/api/documents/{doc_id}/download", headers=headers_stu_b
        ).status_code
        == 403
    )

    # Unrelated office AND downstream office before app reaches it -> 403
    for blocked_headers in (headers_unrelated, headers_downstream):
        assert (
            client.get(
                f"/api/documents/{doc_id}/download", headers=blocked_headers
            ).status_code
            == 403
        )

    # Unlinked OFFICE user (office_id=None) -> 403 on existing and nonexistent doc ID
    unlinked_user = User(
        email=f"unlinked_dl_{uuid4().hex[:8]}@test.local",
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

    for target_id in (doc_id, 9999999):
        r_unlinked = client.get(
            f"/api/documents/{target_id}/download", headers=unlinked_headers
        )
        assert r_unlinked.status_code == 403
        assert r_unlinked.json()["detail"] == "User is not linked to an office"

    # Nonexistent document_id -> 404 for valid Student, Office, Admin
    for valid_headers in (headers_stu_a, headers_a, admin_headers):
        assert (
            client.get(
                "/api/documents/9999999/download", headers=valid_headers
            ).status_code
            == 404
        )

    # Unauthenticated -> 401
    assert client.get(f"/api/documents/{doc_id}/download").status_code == 401


def test_download_storage_missing_and_gcm_tamper_integrity(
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
        title="Integrity Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "doc_missing", "label": "Missing", "type": "file", "required": True},
            {"id": "doc_tamper", "label": "Tamper", "type": "file", "required": True},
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
            "answers_json": json.dumps({"note": "Integrity"}),
            "file_field_ids": ["doc_missing", "doc_tamper"],
        },
        files=[
            ("files", ("missing.pdf", PDF_BYTES, "application/pdf")),
            ("files", ("tamper.png", PNG_BYTES, "image/png")),
        ],
    )
    assert r_sub.status_code == 201
    docs_by_field = {
        doc.field_id: doc
        for doc in db_session.scalars(
            select(Document).where(Document.application_id == r_sub.json()["id"])
        ).all()
    }

    # 1. Delete .enc file from disk -> 500 without leaking stored_uuid_name or path
    missing_doc = docs_by_field["doc_missing"]
    (tmp_path / missing_doc.stored_uuid_name).unlink()
    r_missing = client.get(
        f"/api/documents/{missing_doc.id}/download", headers=student_headers
    )
    assert r_missing.status_code == 500
    assert r_missing.json()["detail"] == "Stored document file is unavailable"
    assert missing_doc.stored_uuid_name not in r_missing.text
    assert str(tmp_path) not in r_missing.text

    # 2. Flip a byte in .enc file on disk -> 500 GCM auth failure without leaking internals
    tamper_doc = docs_by_field["doc_tamper"]
    tamper_path = tmp_path / tamper_doc.stored_uuid_name
    raw_cipher = bytearray(tamper_path.read_bytes())
    raw_cipher[-1] ^= 0xFF
    tamper_path.write_bytes(bytes(raw_cipher))

    r_tamper = client.get(
        f"/api/documents/{tamper_doc.id}/download", headers=student_headers
    )
    assert r_tamper.status_code == 500
    assert r_tamper.json()["detail"] == "Document decryption failed"
    assert tamper_doc.stored_uuid_name not in r_tamper.text
    assert str(tmp_path) not in r_tamper.text


def test_download_zero_n_plus_1_query_bound(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    second_office_bundle,
    admin_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    office_a, _, headers_a = dept_office_bundle
    office_b, _, headers_b = second_office_bundle
    office_c, _, _ = admin_office_bundle
    _, student_headers = student_bundle

    # Form issued by office_a, DAG: office_b -> office_c -> END
    form = _publish_form(
        client,
        headers_a,
        title="Query Bound Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "doc", "label": "Doc", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_b.id},
            {"client_id": "st2", "node_type": "OFFICE", "office_id": office_c.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "st2"},
            {"source_client_id": "st2", "target_client_id": "e"},
        ],
    )

    # Create 4 history rows: SUBMITTED -> CORRECTION_REQUESTED -> RESUBMITTED -> APPROVED (moves to office_c)
    r_sub = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "v1"}),
            "file_field_ids": ["doc"],
        },
        files=[("files", ("bound.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]
    doc_id = r_sub.json()["documents"][0]["id"]

    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_b,
            json={"action": "REQUEST_CORRECTION", "comment": "Fix note"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/student/applications/{app_id}/resubmit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": "v2"})},
        ).status_code
        == 200
    )
    r_app = client.post(
        f"/api/office/applications/{app_id}/action",
        headers=headers_b,
        json={"action": "APPROVE"},
    )
    assert r_app.status_code == 200
    assert len(r_app.json()["history"]) == 4

    def _measure(req_headers: dict[str, str]) -> list[str]:
        db_session.expire_all()
        conn = db_session.connection()
        executed_sql: list[str] = []

        def _on_sql(conn, cursor, statement, parameters, context, executemany):
            executed_sql.append(statement)

        event.listen(conn, "before_cursor_execute", _on_sql)
        try:
            resp = client.get(
                f"/api/documents/{doc_id}/download", headers=req_headers
            )
        finally:
            event.remove(conn, "before_cursor_execute", _on_sql)

        assert resp.status_code == 200
        assert resp.content == PDF_BYTES
        return executed_sql

    office_sql = _measure(headers_b)  # past-stage OFFICE
    assert 1 <= len(office_sql) <= 3

    student_sql = _measure(student_headers)  # STUDENT owner
    assert 1 <= len(student_sql) <= 2
