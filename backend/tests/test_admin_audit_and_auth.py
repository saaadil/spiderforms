import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import jwt
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Application, User

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"
STATUS_KEYS = {"IN_PROGRESS", "CORRECTION_REQUIRED", "APPROVED", "REJECTED"}


def _capture_sql(db_session: Session):
    db_session.expire_all()
    conn = db_session.connection()
    executed_sql: list[str] = []

    def _on_sql(conn, cursor, statement, parameters, context, executemany):
        executed_sql.append(statement)

    return conn, executed_sql, _on_sql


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


def test_change_password_revokes_old_jwt_and_emits_for_update(
    client: TestClient,
    db_session: Session,
    student_bundle,
):
    student_user, old_headers = student_bundle

    assert client.get("/api/auth/me", headers=old_headers).status_code == 200

    # Unauthenticated -> 401
    r_unauth = client.post(
        "/api/auth/change-password",
        json={"current_password": "studentpass123", "new_password": "NewPassword123!"},
    )
    assert r_unauth.status_code == 401

    # Wrong current password -> 400 without revoking token
    r_wrong = client.post(
        "/api/auth/change-password",
        headers=old_headers,
        json={"current_password": "wrongpassword", "new_password": "NewPassword123!"},
    )
    assert r_wrong.status_code == 400
    assert r_wrong.json()["detail"] == "Current password is incorrect"
    assert client.get("/api/auth/me", headers=old_headers).status_code == 200

    # Same password -> 400 without revoking token
    r_same = client.post(
        "/api/auth/change-password",
        headers=old_headers,
        json={"current_password": "studentpass123", "new_password": "studentpass123"},
    )
    assert r_same.status_code == 400
    assert (
        r_same.json()["detail"] == "New password must be different from current password"
    )
    assert client.get("/api/auth/me", headers=old_headers).status_code == 200

    # Too-short or over-max new_password -> 422
    assert (
        client.post(
            "/api/auth/change-password",
            headers=old_headers,
            json={"current_password": "studentpass123", "new_password": "short"},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/auth/change-password",
            headers=old_headers,
            json={"current_password": "studentpass123", "new_password": "x" * 129},
        ).status_code
        == 422
    )

    # Valid password change -> 200, emits FOR UPDATE, returns fresh token, revokes old token
    conn, executed_sql, on_sql = _capture_sql(db_session)
    event.listen(conn, "before_cursor_execute", on_sql)
    try:
        r_ok = client.post(
            "/api/auth/change-password",
            headers=old_headers,
            json={
                "current_password": "studentpass123",
                "new_password": "NewStudentPass123!",
            },
        )
    finally:
        event.remove(conn, "before_cursor_execute", on_sql)

    assert r_ok.status_code == 200, r_ok.text
    assert any("FOR UPDATE" in sql.upper() for sql in executed_sql)

    body = r_ok.json()
    assert body["token_type"] == "bearer"
    assert body["user"]["id"] == student_user.id

    fresh_token = body["access_token"]
    fresh_payload = jwt.decode(
        fresh_token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM]
    )
    assert fresh_payload["sub"] == str(student_user.id)
    assert fresh_payload["tv"] == 1

    # Old JWT immediately revoked
    assert client.get("/api/auth/me", headers=old_headers).status_code == 401

    # Fresh JWT works
    fresh_headers = {"Authorization": f"Bearer {fresh_token}"}
    assert client.get("/api/auth/me", headers=fresh_headers).status_code == 200

    # Old password fails login, new password succeeds
    assert (
        client.post(
            "/api/auth/login",
            json={"identifier": student_user.roll_number, "password": "studentpass123"},
        ).status_code
        == 401
    )
    r_login = client.post(
        "/api/auth/login",
        json={"identifier": student_user.roll_number, "password": "NewStudentPass123!"},
    )
    assert r_login.status_code == 200
    relogin_payload = jwt.decode(
        r_login.json()["access_token"],
        settings.JWT_SECRET,
        algorithms=[settings.JWT_ALGORITHM],
    )
    assert relogin_payload["tv"] == 1

    db_session.expire_all()
    refreshed_user = db_session.get(User, student_user.id)
    assert refreshed_user is not None
    assert refreshed_user.token_version == 1


def test_logout_all_and_token_version_claim_validation(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    student_bundle,
):
    _, office_user, _ = dept_office_bundle
    student_user, _ = student_bundle

    # Unauthenticated -> 401
    assert client.post("/api/auth/logout-all").status_code == 401

    # Issue two active tokens for the same user
    r_l1 = client.post(
        "/api/auth/login",
        json={"identifier": office_user.email, "password": "officepass123"},
    )
    r_l2 = client.post(
        "/api/auth/login",
        json={"identifier": office_user.email, "password": "officepass123"},
    )
    assert r_l1.status_code == 200 and r_l2.status_code == 200
    headers_1 = {"Authorization": f"Bearer {r_l1.json()['access_token']}"}
    headers_2 = {"Authorization": f"Bearer {r_l2.json()['access_token']}"}

    assert client.get("/api/auth/me", headers=headers_1).status_code == 200
    assert client.get("/api/auth/me", headers=headers_2).status_code == 200

    conn, executed_sql, on_sql = _capture_sql(db_session)
    event.listen(conn, "before_cursor_execute", on_sql)
    try:
        r_logout = client.post("/api/auth/logout-all", headers=headers_1)
    finally:
        event.remove(conn, "before_cursor_execute", on_sql)

    assert r_logout.status_code == 204
    assert any("FOR UPDATE" in sql.upper() for sql in executed_sql)

    # Both previously issued tokens are revoked
    assert client.get("/api/auth/me", headers=headers_1).status_code == 401
    assert client.get("/api/auth/me", headers=headers_2).status_code == 401

    # Re-login works with incremented token_version
    r_relogin = client.post(
        "/api/auth/login",
        json={"identifier": office_user.email, "password": "officepass123"},
    )
    assert r_relogin.status_code == 200
    new_token = r_relogin.json()["access_token"]
    new_payload = jwt.decode(
        new_token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM]
    )
    assert new_payload["tv"] == 1
    assert (
        client.get(
            "/api/auth/me", headers={"Authorization": f"Bearer {new_token}"}
        ).status_code
        == 200
    )

    # Manual JWTs with missing or invalid/bool tv are rejected with 401
    exp = datetime.now(timezone.utc) + timedelta(minutes=30)

    missing_tv_token = jwt.encode(
        {"sub": str(student_user.id), "role": student_user.role, "exp": exp},
        settings.JWT_SECRET,
        algorithm=settings.JWT_ALGORITHM,
    )
    assert (
        client.get(
            "/api/auth/me", headers={"Authorization": f"Bearer {missing_tv_token}"}
        ).status_code
        == 401
    )

    # Student currently has token_version == 0; bool False == 0 in Python must still fail
    bool_false_tv_token = jwt.encode(
        {
            "sub": str(student_user.id),
            "role": student_user.role,
            "tv": False,
            "exp": exp,
        },
        settings.JWT_SECRET,
        algorithm=settings.JWT_ALGORITHM,
    )
    assert (
        client.get(
            "/api/auth/me", headers={"Authorization": f"Bearer {bool_false_tv_token}"}
        ).status_code
        == 401
    )

    # Office user has token_version == 1; bool True == 1 in Python must also fail
    bool_true_tv_token = jwt.encode(
        {"sub": str(office_user.id), "role": office_user.role, "tv": True, "exp": exp},
        settings.JWT_SECRET,
        algorithm=settings.JWT_ALGORITHM,
    )
    assert (
        client.get(
            "/api/auth/me", headers={"Authorization": f"Bearer {bool_true_tv_token}"}
        ).status_code
        == 401
    )

    str_tv_token = jwt.encode(
        {"sub": str(student_user.id), "role": student_user.role, "tv": "0", "exp": exp},
        settings.JWT_SECRET,
        algorithm=settings.JWT_ALGORITHM,
    )
    assert (
        client.get(
            "/api/auth/me", headers={"Authorization": f"Bearer {str_tv_token}"}
        ).status_code
        == 401
    )


def test_admin_applications_filters_search_escaping_ordering_and_zero_n1(
    client: TestClient,
    db_session: Session,
    admin_headers: dict[str, str],
    office_factory,
    student_factory,
):
    suffix = uuid4().hex[:6].upper()
    issuer_office, _, issuer_headers = office_factory(office_type="DEPARTMENT")
    stage_a_office, _, stage_a_headers = office_factory(office_type="ADMIN_OFFICE")
    stage_b_office, _, stage_b_headers = office_factory(office_type="ADMIN_OFFICE")
    other_office, _, other_headers = office_factory(office_type="DEPARTMENT")

    student_1, student_1_headers = student_factory(
        department_id=issuer_office.id,
        academic_year=2,
        roll_number=f"AUD{suffix}1",
        email=f"audit_alice_{suffix.lower()}@test.local",
    )
    student_1.full_name = f"Alice Audit {suffix}"
    student_2, student_2_headers = student_factory(
        department_id=issuer_office.id,
        academic_year=3,
        roll_number=f"AUD{suffix}2",
        email=f"audit_bob_{suffix.lower()}@test.local",
    )
    student_2.full_name = f"Bob Reviewer {suffix}"
    db_session.commit()

    # Form 1 (issued by issuer_office): START -> stage_a -> stage_b -> END (plus direct END when fast_track=True)
    form_multi = _publish_form(
        client,
        issuer_headers,
        title=f"100%_Bonus\\ Form {suffix}",
        fields_schema=[
            {"id": "reason", "label": "Reason", "type": "text", "required": True},
            {"id": "fast_track", "label": "Fast Track", "type": "checkbox", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "a", "node_type": "OFFICE", "office_id": stage_a_office.id},
            {"client_id": "b", "node_type": "OFFICE", "office_id": stage_b_office.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {
                "source_client_id": "s",
                "target_client_id": "e",
                "priority": 0,
                "condition": {"field": "fast_track", "op": "==", "value": True},
            },
            {"source_client_id": "s", "target_client_id": "a"},
            {"source_client_id": "a", "target_client_id": "b"},
            {"source_client_id": "b", "target_client_id": "e"},
        ],
    )

    # Form 2 (issued by other_office): START -> other_office -> END
    # Title intentionally looks like a wildcard match for 100%_Bonus if unescaped
    form_other = _publish_form(
        client,
        other_headers,
        title=f"100XYZBonusA Form {suffix}",
        fields_schema=[{"id": "reason", "label": "Reason", "type": "text", "required": True}],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o", "node_type": "OFFICE", "office_id": other_office.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "o"},
            {"source_client_id": "o", "target_client_id": "e"},
        ],
    )

    def _submit(headers: dict[str, str], form_id: int, answers: dict) -> int:
        r = client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=headers,
            data={"answers_json": json.dumps(answers)},
        )
        assert r.status_code == 201, r.text
        return r.json()["id"]

    # 1. IN_PROGRESS at stage_a (issued by issuer_office; has NOT reached stage_b)
    app_in_progress = _submit(
        student_1_headers, form_multi["id"], {"reason": "First", "fast_track": False}
    )

    # 2. Past stage_a + current at stage_b + multiple history entries for stage_a
    # (issued by issuer_office, requested correction twice/once, resubmitted, approved to stage_b)
    app_at_b = _submit(
        student_1_headers, form_multi["id"], {"reason": "Moved to B", "fast_track": False}
    )
    assert (
        client.post(
            f"/api/office/applications/{app_at_b}/action",
            headers=stage_a_headers,
            json={"action": "REQUEST_CORRECTION", "comment": "Fix once"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/student/applications/{app_at_b}/resubmit",
            headers=student_1_headers,
            data={
                "answers_json": json.dumps({"reason": "Fixed once", "fast_track": False})
            },
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/office/applications/{app_at_b}/action",
            headers=stage_a_headers,
            json={"action": "APPROVE", "comment": "Forward to B"},
        ).status_code
        == 200
    )

    # 3. CORRECTION_REQUIRED at other_office
    app_corr = _submit(student_2_headers, form_other["id"], {"reason": "Need edit"})
    assert (
        client.post(
            f"/api/office/applications/{app_corr}/action",
            headers=other_headers,
            json={"action": "REQUEST_CORRECTION", "comment": "Clarify"},
        ).status_code
        == 200
    )

    # 4. APPROVED via auto-approve
    app_approved = _submit(
        student_2_headers, form_multi["id"], {"reason": "Auto", "fast_track": True}
    )

    # 5. REJECTED at other_office
    app_rejected = _submit(student_2_headers, form_other["id"], {"reason": "Reject me"})
    assert (
        client.post(
            f"/api/office/applications/{app_rejected}/action",
            headers=other_headers,
            json={"action": "REJECT", "comment": "Incomplete"},
        ).status_code
        == 200
    )

    # Set explicit submitted_at timestamps including a tie between app_approved and app_rejected
    base_ts = datetime(2026, 6, 1, 10, 0, 0, tzinfo=timezone.utc)
    ts_map = {
        app_in_progress: base_ts + timedelta(minutes=1),
        app_at_b: base_ts + timedelta(minutes=2),
        app_corr: base_ts + timedelta(minutes=3),
        app_approved: base_ts + timedelta(minutes=5),
        app_rejected: base_ts + timedelta(minutes=5),
    }
    for aid, ts in ts_map.items():
        row = db_session.get(Application, aid)
        assert row is not None
        row.submitted_at = ts
    db_session.commit()

    # Global list ordering: submitted_at DESC, id DESC
    # Also test zero-N+1 query bound across all 5+ apps
    conn, executed_sql, on_sql = _capture_sql(db_session)
    event.listen(conn, "before_cursor_execute", on_sql)
    try:
        r_all = client.get("/api/admin/applications?limit=200", headers=admin_headers)
    finally:
        event.remove(conn, "before_cursor_execute", on_sql)

    assert r_all.status_code == 200
    assert 1 <= len(executed_sql) <= 3, f"Expected <= 3 SQL queries, got {len(executed_sql)}"
    all_items = r_all.json()
    scoped_ids = [item["id"] for item in all_items if item["id"] in ts_map]
    assert scoped_ids == [
        app_rejected,
        app_approved,
        app_corr,
        app_at_b,
        app_in_progress,
    ]

    # Status filter
    assert [
        a["id"]
        for a in client.get(
            f"/api/admin/applications?status=CORRECTION_REQUIRED&student_id={student_2.id}",
            headers=admin_headers,
        ).json()
    ] == [app_corr]
    assert [
        a["id"]
        for a in client.get(
            f"/api/admin/applications?status=APPROVED&student_id={student_2.id}",
            headers=admin_headers,
        ).json()
    ] == [app_approved]
    assert [
        a["id"]
        for a in client.get(
            f"/api/admin/applications?status=REJECTED&student_id={student_2.id}",
            headers=admin_headers,
        ).json()
    ] == [app_rejected]

    # form_id filter
    r_form = client.get(
        f"/api/admin/applications?form_id={form_other['id']}", headers=admin_headers
    )
    assert r_form.status_code == 200
    assert [a["id"] for a in r_form.json()] == [app_rejected, app_corr]

    # office_id filter:
    # stage_a_office has app_in_progress (current) and app_at_b (past stage with 2 history rows, ZERO duplicates!)
    r_stage_a = client.get(
        f"/api/admin/applications?office_id={stage_a_office.id}", headers=admin_headers
    )
    assert r_stage_a.status_code == 200
    assert [a["id"] for a in r_stage_a.json()] == [app_at_b, app_in_progress]

    # issuer_office matches all 3 form_multi apps (even auto-approved with no office stage & app moved to B)
    r_issuer = client.get(
        f"/api/admin/applications?office_id={issuer_office.id}", headers=admin_headers
    )
    assert r_issuer.status_code == 200
    assert [a["id"] for a in r_issuer.json()] == [
        app_approved,
        app_at_b,
        app_in_progress,
    ]

    # stage_b_office matches ONLY app_at_b (not app_in_progress which is still at stage_a)
    r_stage_b = client.get(
        f"/api/admin/applications?office_id={stage_b_office.id}", headers=admin_headers
    )
    assert r_stage_b.status_code == 200
    assert [a["id"] for a in r_stage_b.json()] == [app_at_b]

    # student_id + pagination
    r_s2 = client.get(
        f"/api/admin/applications?student_id={student_2.id}&limit=1&offset=1",
        headers=admin_headers,
    )
    assert r_s2.status_code == 200
    assert [a["id"] for a in r_s2.json()] == [app_approved]

    # Search by full_name (case-insensitive + spaces), roll_number, email, and form title
    assert [
        a["id"]
        for a in client.get(
            f"/api/admin/applications?search=  alice audit {suffix.lower()}  ",
            headers=admin_headers,
        ).json()
    ] == [app_at_b, app_in_progress]

    assert [
        a["id"]
        for a in client.get(
            f"/api/admin/applications?search=aud{suffix.lower()}2",
            headers=admin_headers,
        ).json()
    ] == [app_rejected, app_approved, app_corr]

    assert [
        a["id"]
        for a in client.get(
            f"/api/admin/applications?search=audit_bob_{suffix.lower()}@test.local",
            headers=admin_headers,
        ).json()
    ] == [app_rejected, app_approved, app_corr]

    # Literal %, _, and \ escaping in search must NOT match 100XYZBonusA
    r_escaped = client.get(
        "/api/admin/applications",
        headers=admin_headers,
        params={"search": f"  100%_Bonus\\ Form {suffix}  "},
    )
    assert r_escaped.status_code == 200
    assert [a["id"] for a in r_escaped.json()] == [
        app_approved,
        app_at_b,
        app_in_progress,
    ]

    # Blank search should not fail or strip everything away
    r_blank = client.get(
        f"/api/admin/applications?student_id={student_1.id}&search=   ",
        headers=admin_headers,
    )
    assert r_blank.status_code == 200
    assert len(r_blank.json()) == 2

    # Validation errors -> 422
    for bad_query in (
        "status=BOGUS",
        "limit=0",
        "limit=201",
        "offset=-1",
        "form_id=0",
        "office_id=0",
        "student_id=0",
        f"search={'a' * 201}",
    ):
        assert (
            client.get(
                f"/api/admin/applications?{bad_query}", headers=admin_headers
            ).status_code
            == 422
        ), bad_query

    # RBAC
    assert client.get("/api/admin/applications").status_code == 401
    for non_admin in (student_1_headers, stage_a_headers):
        assert (
            client.get("/api/admin/applications", headers=non_admin).status_code == 403
        )


def test_admin_application_detail_and_rbac(
    client: TestClient,
    admin_headers: dict[str, str],
    dept_office_bundle,
    student_bundle,
    monkeypatch,
    tmp_path: Path,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    office_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form = _publish_form(
        client,
        headers_a,
        title="Admin Detail Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "receipt", "label": "Receipt", "type": "file", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "a", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "a"},
            {"source_client_id": "a", "target_client_id": "e"},
        ],
    )

    r_sub = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps({"note": "Check me"}),
            "file_field_ids": ["receipt"],
        },
        files=[("files", ("receipt.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]

    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_a,
            json={"action": "APPROVE", "comment": "Looks good"},
        ).status_code
        == 200
    )

    r_detail = client.get(f"/api/admin/applications/{app_id}", headers=admin_headers)
    assert r_detail.status_code == 200
    detail = r_detail.json()
    assert detail["id"] == app_id
    assert detail["status"] == "APPROVED"
    assert detail["answers"] == {"note": "Check me"}
    assert len(detail["fields_schema"]) == 2
    assert len(detail["documents"]) == 1
    doc_meta = detail["documents"][0]
    assert doc_meta["original_filename"] == "receipt.pdf"
    assert "stored_uuid_name" not in doc_meta
    assert "encrypted_dek" not in doc_meta
    assert "file_nonce" not in doc_meta
    assert [entry["action"] for entry in detail["history"]] == ["SUBMITTED", "APPROVED"]

    # Nonexistent -> 404
    assert (
        client.get("/api/admin/applications/99999999", headers=admin_headers).status_code
        == 404
    )

    # RBAC & unauthenticated
    assert client.get(f"/api/admin/applications/{app_id}").status_code == 401
    for non_admin in (student_headers, headers_a):
        assert (
            client.get(
                f"/api/admin/applications/{app_id}", headers=non_admin
            ).status_code
            == 403
        )


def test_admin_stats_deltas_query_bound_and_rbac(
    client: TestClient,
    db_session: Session,
    admin_headers: dict[str, str],
    office_factory,
    student_factory,
):
    # RBAC & unauthenticated
    assert client.get("/api/admin/stats").status_code == 401

    r_baseline = client.get("/api/admin/stats", headers=admin_headers)
    assert r_baseline.status_code == 200
    baseline = r_baseline.json()
    assert set(baseline["applications_by_status"].keys()) == STATUS_KEYS

    # Create 2 offices (1 active, 1 inactive; each also creates an OFFICE user)
    active_office, _, active_office_headers = office_factory(
        office_type="DEPARTMENT", is_active=True
    )
    _, _, _ = office_factory(office_type="ADMIN_OFFICE", is_active=False)

    # Create 2 students
    _, s1_headers = student_factory(department_id=active_office.id, academic_year=1)
    _, s2_headers = student_factory(department_id=active_office.id, academic_year=2)

    # Create 2 forms (1 draft, 1 published)
    r_draft = client.post(
        "/api/forms",
        headers=active_office_headers,
        json={"title": "Stats Draft Form", "fields_schema": []},
    )
    assert r_draft.status_code == 201

    published_form = _publish_form(
        client,
        active_office_headers,
        title="Stats Published Form",
        fields_schema=[
            {"id": "auto_ok", "label": "Auto OK", "type": "checkbox", "required": True}
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "a", "node_type": "OFFICE", "office_id": active_office.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {
                "source_client_id": "s",
                "target_client_id": "e",
                "priority": 0,
                "condition": {"field": "auto_ok", "op": "==", "value": True},
            },
            {"source_client_id": "s", "target_client_id": "a"},
            {"source_client_id": "a", "target_client_id": "e"},
        ],
    )

    def _sub(headers: dict[str, str], auto_ok: bool) -> int:
        r = client.post(
            f"/api/student/forms/{published_form['id']}/submit",
            headers=headers,
            data={"answers_json": json.dumps({"auto_ok": auto_ok})},
        )
        assert r.status_code == 201
        return r.json()["id"]

    # Create 4 applications covering all 4 statuses
    _sub(s1_headers, False)  # IN_PROGRESS
    _sub(s1_headers, True)  # APPROVED
    app_corr = _sub(s2_headers, False)
    assert (
        client.post(
            f"/api/office/applications/{app_corr}/action",
            headers=active_office_headers,
            json={"action": "REQUEST_CORRECTION", "comment": "Need update"},
        ).status_code
        == 200
    )
    app_rej = _sub(s2_headers, False)
    assert (
        client.post(
            f"/api/office/applications/{app_rej}/action",
            headers=active_office_headers,
            json={"action": "REJECT", "comment": "Declined"},
        ).status_code
        == 200
    )

    # RBAC check using freshly created student & office headers
    for non_admin in (s1_headers, active_office_headers):
        assert client.get("/api/admin/stats", headers=non_admin).status_code == 403

    # Verify stats deltas and O(1) query bound (<= 13 SQL statements)
    conn, executed_sql, on_sql = _capture_sql(db_session)
    event.listen(conn, "before_cursor_execute", on_sql)
    try:
        r_after = client.get("/api/admin/stats", headers=admin_headers)
    finally:
        event.remove(conn, "before_cursor_execute", on_sql)

    assert r_after.status_code == 200
    assert 1 <= len(executed_sql) <= 13, f"Expected <= 13 SQL queries, got {len(executed_sql)}"
    assert r_after.headers.get("cache-control") == "no-store"

    after = r_after.json()
    assert after["total_offices"] == baseline["total_offices"] + 2
    assert after["active_offices"] == baseline["active_offices"] + 1
    assert after["total_students"] == baseline["total_students"] + 2
    assert after["total_forms"] == baseline["total_forms"] + 2
    assert after["published_forms"] == baseline["published_forms"] + 1
    assert after["total_applications"] == baseline["total_applications"] + 4
    assert after["completed_applications"] == baseline["completed_applications"] + 2

    assert set(after["applications_by_status"].keys()) == STATUS_KEYS
    for key in STATUS_KEYS:
        assert (
            after["applications_by_status"][key]
            == baseline["applications_by_status"][key] + 1
        )
