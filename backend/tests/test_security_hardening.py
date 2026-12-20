import json
import re
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import settings

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"
UUID_HEX_RE = re.compile(r"\A[0-9a-f]{32}\Z")


def test_request_id_generated_preserved_and_replaced(client: TestClient) -> None:
    # Generated when absent
    r_absent = client.get("/health")
    assert r_absent.status_code in (200, 503)
    generated = r_absent.headers.get("x-request-id")
    assert generated is not None
    assert UUID_HEX_RE.fullmatch(generated)

    # Preserved when valid (including max 64 chars)
    valid_id = "req-123_abc.DEF"
    r_valid = client.get("/health", headers={"X-Request-ID": valid_id})
    assert r_valid.headers.get("x-request-id") == valid_id

    max_len_id = "a" * 64
    r_max = client.get("/health", headers={"X-Request-ID": max_len_id})
    assert r_max.headers.get("x-request-id") == max_len_id

    # Replaced when empty, malformed, or > 64 chars
    for bad_id in ("", "bad space", "bad/slash", "<script>alert(1)</script>", "a" * 65):
        r_bad = client.get("/health", headers={"X-Request-ID": bad_id})
        replaced = r_bad.headers.get("x-request-id")
        assert replaced is not None
        assert replaced != bad_id
        assert UUID_HEX_RE.fullmatch(replaced)


def test_nosniff_present_on_json_and_4xx_and_single_on_document_download(
    client: TestClient,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    student_bundle,
) -> None:
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    # Standard JSON endpoint
    r_public = client.get("/api/public/departments")
    assert r_public.status_code == 200
    assert r_public.headers.get_list("x-content-type-options") == ["nosniff"]

    # 4xx endpoints (401/403 and 404)
    r_unauth = client.get("/api/auth/me")
    assert r_unauth.status_code in (401, 403)
    assert r_unauth.headers.get_list("x-content-type-options") == ["nosniff"]

    _, student_headers = student_bundle
    r_missing = client.get("/api/documents/999999/download", headers=student_headers)
    assert r_missing.status_code == 404
    assert r_missing.headers.get_list("x-content-type-options") == ["nosniff"]

    # Create + publish form with a file field, submit, then download
    office, _, office_headers = dept_office_bundle
    r_form = client.post(
        "/api/forms",
        headers=office_headers,
        json={
            "title": "Security Header Form",
            "fields_schema": [
                {"id": "attachment", "label": "Attachment", "type": "file", "required": True}
            ],
        },
    )
    assert r_form.status_code == 201, r_form.text
    form_id = r_form.json()["id"]

    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=office_headers,
        json={
            "nodes": [
                {"client_id": "s", "node_type": "START"},
                {"client_id": "o1", "node_type": "OFFICE", "office_id": office.id},
                {"client_id": "e", "node_type": "END"},
            ],
            "edges": [
                {"source_client_id": "s", "target_client_id": "o1"},
                {"source_client_id": "o1", "target_client_id": "e"},
            ],
        },
    )
    assert r_wf.status_code == 200, r_wf.text

    r_pub = client.post(f"/api/forms/{form_id}/publish", headers=office_headers)
    assert r_pub.status_code == 200, r_pub.text

    r_sub = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({}), "file_field_ids": ["attachment"]},
        files=[("files", ("doc.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201, r_sub.text
    doc_id = r_sub.json()["documents"][0]["id"]

    r_dl = client.get(
        f"/api/documents/{doc_id}/download",
        headers={**student_headers, "X-Request-ID": "dl-req-42"},
    )
    assert r_dl.status_code == 200
    assert r_dl.content == PDF_BYTES
    assert r_dl.headers.get_list("x-content-type-options") == ["nosniff"]
    assert r_dl.headers.get("x-request-id") == "dl-req-42"


def test_cors_preflight_methods_headers_and_expose_request_id(client: TestClient) -> None:
    allowed_origin = settings.CORS_ORIGINS[0]

    # Allowed preflight with Authorization, Content-Type, Accept, X-Request-ID
    r_preflight = client.options(
        "/api/auth/login",
        headers={
            "Origin": allowed_origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type, Accept, X-Request-ID",
            "X-Request-ID": "cors-preflight-1",
        },
    )
    assert r_preflight.status_code == 200
    assert r_preflight.headers.get("access-control-allow-origin") == allowed_origin
    assert r_preflight.headers.get("x-request-id") == "cors-preflight-1"
    assert r_preflight.headers.get_list("x-content-type-options") == ["nosniff"]

    allow_headers = {
        h.strip().lower()
        for h in (r_preflight.headers.get("access-control-allow-headers") or "").split(",")
        if h.strip()
    }
    assert {"authorization", "content-type", "accept", "x-request-id"}.issubset(allow_headers)

    allow_methods = {
        m.strip().upper()
        for m in (r_preflight.headers.get("access-control-allow-methods") or "").split(",")
        if m.strip()
    }
    assert {"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}.issubset(allow_methods)

    # Disallowed custom header fails preflight
    r_bad_header = client.options(
        "/api/auth/login",
        headers={
            "Origin": allowed_origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "X-Disallowed-Custom-Header",
        },
    )
    assert r_bad_header.status_code == 400
    assert r_bad_header.headers.get_list("x-content-type-options") == ["nosniff"]
    assert r_bad_header.headers.get("x-request-id") is not None

    # Actual CORS GET exposes Content-Disposition, X-Total-Count, X-Request-ID
    r_get = client.get(
        "/api/public/departments",
        headers={"Origin": allowed_origin, "X-Request-ID": "cors-get-9"},
    )
    assert r_get.status_code == 200
    assert r_get.headers.get("access-control-allow-origin") == allowed_origin
    assert r_get.headers.get("x-request-id") == "cors-get-9"
    exposed = {
        h.strip().lower()
        for h in (r_get.headers.get("access-control-expose-headers") or "").split(",")
        if h.strip()
    }
    assert {"content-disposition", "x-total-count", "x-request-id"}.issubset(exposed)


def test_auth_and_unauthorized_responses_enforce_no_store(client):
    """401/403 and /api/auth/* error responses must never be cached."""
    r_bad_token = client.get(
        "/api/auth/me",
        headers={"Authorization": "Bearer invalid.jwt.token"},
    )
    assert r_bad_token.status_code == 401
    assert r_bad_token.headers.get("cache-control") == "no-store"
    assert r_bad_token.headers.get_list("x-content-type-options") == ["nosniff"]

    r_missing = client.get("/api/auth/me")
    assert r_missing.status_code in (401, 403)
    assert r_missing.headers.get("cache-control") == "no-store"

    r_admin_unauth = client.get(
        "/api/admin/offices",
        headers={"Authorization": "Bearer invalid.jwt.token"},
    )
    assert r_admin_unauth.status_code == 401
    assert r_admin_unauth.headers.get("cache-control") == "no-store"

    r_auth_validation = client.post("/api/auth/login", json={})
    assert r_auth_validation.status_code == 422
    assert r_auth_validation.headers.get("cache-control") == "no-store"
