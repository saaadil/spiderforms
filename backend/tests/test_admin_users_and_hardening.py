import asyncio
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import jwt
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import get_dummy_password_hash, hash_password, verify_password
from app.config import settings
from app.main import app, lifespan
from app.models import User
from app.routers import auth_router


def _capture_sql(db_session: Session):
    db_session.expire_all()
    conn = db_session.connection()
    executed_sql: list[str] = []

    def _on_sql(conn, cursor, statement, parameters, context, executemany):
        executed_sql.append(statement)

    return conn, executed_sql, _on_sql


def _publish_two_stage_form(
    client: TestClient,
    issuer_headers: dict[str, str],
    *,
    title: str,
    stage1_office_id: int,
    stage2_office_id: int,
) -> dict:
    r_create = client.post(
        "/api/forms",
        headers=issuer_headers,
        json={
            "title": title,
            "fields_schema": [
                {"id": "reason", "label": "Reason", "type": "text", "required": True},
                {
                    "id": "fast_end",
                    "label": "Fast End",
                    "type": "checkbox",
                    "required": True,
                },
            ],
        },
    )
    assert r_create.status_code == 201, r_create.text
    form_id = r_create.json()["id"]

    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=issuer_headers,
        json={
            "nodes": [
                {"client_id": "s", "node_type": "START"},
                {"client_id": "o1", "node_type": "OFFICE", "office_id": stage1_office_id},
                {"client_id": "o2", "node_type": "OFFICE", "office_id": stage2_office_id},
                {"client_id": "e", "node_type": "END"},
            ],
            "edges": [
                {
                    "source_client_id": "s",
                    "target_client_id": "e",
                    "priority": 0,
                    "condition": {"field": "fast_end", "op": "==", "value": True},
                },
                {"source_client_id": "s", "target_client_id": "o1"},
                {"source_client_id": "o1", "target_client_id": "o2"},
                {"source_client_id": "o2", "target_client_id": "e"},
            ],
        },
    )
    assert r_wf.status_code == 200, r_wf.text

    r_pub = client.post(f"/api/forms/{form_id}/publish", headers=issuer_headers)
    assert r_pub.status_code == 200, r_pub.text
    return r_pub.json()


def test_admin_users_filtering_search_pagination_and_query_bound(
    client: TestClient,
    db_session: Session,
    admin_headers: dict[str, str],
    office_factory,
    student_factory,
):
    suffix = uuid4().hex[:6].upper()
    dept1, office_user1, office1_headers = office_factory(office_type="DEPARTMENT")
    dept2, _, _ = office_factory(office_type="DEPARTMENT")

    # Create 4 students with controlled attributes (including special LIKE chars)
    s1, s1_headers = student_factory(
        department_id=dept1.id,
        academic_year=1,
        roll_number=f"USR{suffix}A",
        email=f"u_alpha_{suffix.lower()}@test.local",
        is_active=True,
    )
    s1.full_name = f"User 100%_Match\\ {suffix}"

    s2, _ = student_factory(
        department_id=dept1.id,
        academic_year=2,
        roll_number=f"USR{suffix}B",
        email=f"u_beta_{suffix.lower()}@test.local",
        is_active=False,
    )
    s2.full_name = f"User 100XYZMatchA {suffix}"

    s3, _ = student_factory(
        department_id=dept2.id,
        academic_year=3,
        roll_number=f"USR{suffix}C",
        email=f"u_gamma_{suffix.lower()}@test.local",
        is_active=True,
    )
    s3.full_name = f"Gamma Student {suffix}"

    s4, _ = student_factory(
        department_id=dept1.id,
        academic_year=4,
        roll_number=f"USR{suffix}D",
        email=f"u_delta_{suffix.lower()}@test.local",
        is_active=True,
    )
    s4.full_name = f"Delta Student {suffix}"

    base_ts = datetime(2026, 7, 1, 9, 0, 0, tzinfo=timezone.utc)
    s1.created_at = base_ts + timedelta(minutes=1)
    s2.created_at = base_ts + timedelta(minutes=2)
    s3.created_at = base_ts + timedelta(minutes=3)
    s4.created_at = base_ts + timedelta(minutes=3)  # Tie-break on id DESC
    db_session.commit()

    # Query bound: O(1) across 5+ users (1 auth + 1 count + 1 list = 3)
    conn, executed_sql, on_sql = _capture_sql(db_session)
    event.listen(conn, "before_cursor_execute", on_sql)
    try:
        r_all = client.get("/api/admin/users?limit=200", headers=admin_headers)
    finally:
        event.remove(conn, "before_cursor_execute", on_sql)

    assert r_all.status_code == 200
    assert 1 <= len(executed_sql) <= 3
    all_total = int(r_all.headers["x-total-count"])
    assert all_total >= 5

    # Role filter + department filter + pagination X-Total-Count accuracy
    r_dept1_stu = client.get(
        f"/api/admin/users?role=STUDENT&department_id={dept1.id}&limit=1&offset=1",
        headers=admin_headers,
    )
    assert r_dept1_stu.status_code == 200
    assert r_dept1_stu.headers["x-total-count"] == "3"
    assert [u["id"] for u in r_dept1_stu.json()] == [s2.id]

    # offset > total still reports exact X-Total-Count
    r_past_end = client.get(
        f"/api/admin/users?role=STUDENT&department_id={dept1.id}&limit=1&offset=10",
        headers=admin_headers,
    )
    assert r_past_end.status_code == 200
    assert r_past_end.json() == []
    assert r_past_end.headers["x-total-count"] == "3"

    # is_active filter combined with department_id
    r_active_dept1 = client.get(
        f"/api/admin/users?role=STUDENT&department_id={dept1.id}&is_active=true",
        headers=admin_headers,
    )
    assert r_active_dept1.status_code == 200
    assert r_active_dept1.headers["x-total-count"] == "2"
    assert [u["id"] for u in r_active_dept1.json()] == [s4.id, s1.id]

    r_inactive_dept1 = client.get(
        f"/api/admin/users?department_id={dept1.id}&is_active=false",
        headers=admin_headers,
    )
    assert r_inactive_dept1.status_code == 200
    assert r_inactive_dept1.headers["x-total-count"] == "1"
    assert [u["id"] for u in r_inactive_dept1.json()] == [s2.id]

    # Role=OFFICE filter finds office_user1 when searched by email
    r_office_search = client.get(
        "/api/admin/users",
        headers=admin_headers,
        params={"role": "OFFICE", "search": office_user1.email},
    )
    assert r_office_search.status_code == 200
    assert r_office_search.headers["x-total-count"] == "1"
    assert [u["id"] for u in r_office_search.json()] == [office_user1.id]

    # Search escaping for %, _, and \ + search by roll_number and full_name
    r_escaped = client.get(
        "/api/admin/users",
        headers=admin_headers,
        params={"search": f"  100%_Match\\ {suffix}  "},
    )
    assert r_escaped.status_code == 200
    assert r_escaped.headers["x-total-count"] == "1"
    assert [u["id"] for u in r_escaped.json()] == [s1.id]

    r_roll = client.get(
        f"/api/admin/users?search=usr{suffix.lower()}c", headers=admin_headers
    )
    assert r_roll.status_code == 200
    assert [u["id"] for u in r_roll.json()] == [s3.id]

    # Tie-break ordering check: s4 (higher id) before s3 at identical created_at
    r_tied = client.get(
        f"/api/admin/users?search={suffix}", headers=admin_headers
    )
    assert r_tied.status_code == 200
    assert [u["id"] for u in r_tied.json()] == [s4.id, s3.id, s2.id, s1.id]

    # Validation errors -> 422
    for bad in (
        "role=BOGUS",
        f"search={'a' * 201}",
        "limit=0",
        "limit=201",
        "offset=-1",
        "department_id=0",
    ):
        assert (
            client.get(f"/api/admin/users?{bad}", headers=admin_headers).status_code
            == 422
        ), bad

    # RBAC
    assert client.get("/api/admin/users").status_code == 401
    for non_admin in (s1_headers, office1_headers):
        assert client.get("/api/admin/users", headers=non_admin).status_code == 403


def test_admin_reset_password_and_user_status_lifecycle(
    client: TestClient,
    db_session: Session,
    admin_user: User,
    admin_headers: dict[str, str],
    dept_office_bundle,
    student_bundle,
):
    _, office_user, office_headers = dept_office_bundle
    student_user, student_headers = student_bundle

    # Create a second ADMIN in the test transaction
    suffix = uuid4().hex[:8]
    second_admin = User(
        email=f"other_admin_{suffix}@test.local",
        full_name="Other Admin",
        password_hash=hash_password("adminpass123"),
        role="ADMIN",
        is_active=True,
    )
    db_session.add(second_admin)
    db_session.commit()
    db_session.refresh(second_admin)

    # RBAC & validation on reset-password
    assert (
        client.post(
            f"/api/admin/users/{student_user.id}/reset-password",
            json={"new_password": "ResetPass123!"},
        ).status_code
        == 401
    )
    for non_admin in (student_headers, office_headers):
        assert (
            client.post(
                f"/api/admin/users/{student_user.id}/reset-password",
                headers=non_admin,
                json={"new_password": "ResetPass123!"},
            ).status_code
            == 403
        )
    assert (
        client.post(
            "/api/admin/users/99999999/reset-password",
            headers=admin_headers,
            json={"new_password": "ResetPass123!"},
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/admin/users/{admin_user.id}/reset-password",
            headers=admin_headers,
            json={"new_password": "ResetPass123!"},
        ).status_code
        == 400
    )
    assert (
        client.post(
            f"/api/admin/users/{second_admin.id}/reset-password",
            headers=admin_headers,
            json={"new_password": "ResetPass123!"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/admin/users/{student_user.id}/reset-password",
            headers=admin_headers,
            json={"new_password": "short"},
        ).status_code
        == 422
    )

    # Reset student password -> 204, emits FOR UPDATE, revokes old JWT
    conn, executed_sql, on_sql = _capture_sql(db_session)
    event.listen(conn, "before_cursor_execute", on_sql)
    try:
        r_reset_stu = client.post(
            f"/api/admin/users/{student_user.id}/reset-password",
            headers=admin_headers,
            json={"new_password": "NewStudentPass999!"},
        )
    finally:
        event.remove(conn, "before_cursor_execute", on_sql)

    assert r_reset_stu.status_code == 204
    assert any("FOR UPDATE" in sql.upper() for sql in executed_sql)
    assert client.get("/api/auth/me", headers=student_headers).status_code == 401
    assert (
        client.post(
            "/api/auth/login",
            json={"identifier": student_user.roll_number, "password": "studentpass123"},
        ).status_code
        == 401
    )
    r_stu_login = client.post(
        "/api/auth/login",
        json={
            "identifier": student_user.roll_number,
            "password": "NewStudentPass999!",
        },
    )
    assert r_stu_login.status_code == 200
    student_headers_v1 = {
        "Authorization": f"Bearer {r_stu_login.json()['access_token']}"
    }
    assert client.get("/api/auth/me", headers=student_headers_v1).status_code == 200

    # Reset office password -> 204, revokes old JWT, new password logs in
    assert (
        client.post(
            f"/api/admin/users/{office_user.id}/reset-password",
            headers=admin_headers,
            json={"new_password": "NewOfficePass999!"},
        ).status_code
        == 204
    )
    assert client.get("/api/auth/me", headers=office_headers).status_code == 401
    assert (
        client.post(
            "/api/auth/login",
            json={"identifier": office_user.email, "password": "officepass123"},
        ).status_code
        == 401
    )
    r_off_login = client.post(
        "/api/auth/login",
        json={"identifier": office_user.email, "password": "NewOfficePass999!"},
    )
    assert r_off_login.status_code == 200
    office_headers_v1 = {
        "Authorization": f"Bearer {r_off_login.json()['access_token']}"
    }

    # PATCH /api/admin/users/{user_id}/status RBAC & guards
    assert (
        client.patch(
            f"/api/admin/users/{student_user.id}/status",
            json={"is_active": False},
        ).status_code
        == 401
    )
    for non_admin in (student_headers_v1, office_headers_v1):
        assert (
            client.patch(
                f"/api/admin/users/{student_user.id}/status",
                headers=non_admin,
                json={"is_active": False},
            ).status_code
            == 403
        )
    assert (
        client.patch(
            "/api/admin/users/99999999/status",
            headers=admin_headers,
            json={"is_active": False},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/admin/users/{second_admin.id}/status",
            headers=admin_headers,
            json={"is_active": False},
        ).status_code
        == 403
    )
    assert (
        client.patch(
            f"/api/admin/users/{office_user.id}/status",
            headers=admin_headers,
            json={"is_active": False},
        ).status_code
        == 409
    )

    # Deactivate student -> 200, emits FOR UPDATE, revokes active JWT, blocks login
    conn, executed_sql, on_sql = _capture_sql(db_session)
    event.listen(conn, "before_cursor_execute", on_sql)
    try:
        r_deact = client.patch(
            f"/api/admin/users/{student_user.id}/status",
            headers=admin_headers,
            json={"is_active": False},
        )
    finally:
        event.remove(conn, "before_cursor_execute", on_sql)

    assert r_deact.status_code == 200
    assert r_deact.json()["is_active"] is False
    assert any("FOR UPDATE" in sql.upper() for sql in executed_sql)
    assert client.get("/api/auth/me", headers=student_headers_v1).status_code == 401
    assert (
        client.post(
            "/api/auth/login",
            json={
                "identifier": student_user.roll_number,
                "password": "NewStudentPass999!",
            },
        ).status_code
        == 401
    )

    # Reactivate student -> 200, pre-deactivation JWT remains revoked, fresh login works
    r_react = client.patch(
        f"/api/admin/users/{student_user.id}/status",
        headers=admin_headers,
        json={"is_active": True},
    )
    assert r_react.status_code == 200
    assert r_react.json()["is_active"] is True
    assert client.get("/api/auth/me", headers=student_headers_v1).status_code == 401

    r_stu_relogin = client.post(
        "/api/auth/login",
        json={
            "identifier": student_user.roll_number,
            "password": "NewStudentPass999!",
        },
    )
    assert r_stu_relogin.status_code == 200
    assert (
        client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {r_stu_relogin.json()['access_token']}"},
        ).status_code
        == 200
    )


def test_office_deactivation_permanently_revokes_pre_deactivation_jwts(
    client: TestClient,
    admin_headers: dict[str, str],
    dept_office_bundle,
):
    office, office_user, pre_headers = dept_office_bundle
    assert client.get("/api/auth/me", headers=pre_headers).status_code == 200

    # Deactivate office -> 200, blocks login and /me
    r_off_deact = client.patch(
        f"/api/admin/offices/{office.id}/status",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert r_off_deact.status_code == 200
    assert client.get("/api/auth/me", headers=pre_headers).status_code == 401
    assert (
        client.post(
            "/api/auth/login",
            json={"identifier": office_user.email, "password": "officepass123"},
        ).status_code
        == 401
    )

    # Reactivate office -> 200, pre-deactivation JWT stays revoked (401), fresh login succeeds (200)
    r_off_react = client.patch(
        f"/api/admin/offices/{office.id}/status",
        headers=admin_headers,
        json={"is_active": True},
    )
    assert r_off_react.status_code == 200
    assert client.get("/api/auth/me", headers=pre_headers).status_code == 401

    r_login = client.post(
        "/api/auth/login",
        json={"identifier": office_user.email, "password": "officepass123"},
    )
    assert r_login.status_code == 200
    fresh_payload = jwt.decode(
        r_login.json()["access_token"],
        settings.JWT_SECRET,
        algorithms=[settings.JWT_ALGORITHM],
    )
    assert fresh_payload["tv"] == 1
    assert (
        client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {r_login.json()['access_token']}"},
        ).status_code
        == 200
    )


def test_x_total_count_headers_no_double_counting_and_cors_expose_headers(
    client: TestClient,
    admin_headers: dict[str, str],
    office_factory,
    student_factory,
):
    office_a, _, headers_a = office_factory(office_type="DEPARTMENT")
    office_b, _, headers_b = office_factory(office_type="ADMIN_OFFICE")
    student, student_headers = student_factory(department_id=office_a.id, academic_year=2)

    form = _publish_two_stage_form(
        client,
        headers_a,
        title="Pagination Total Form",
        stage1_office_id=office_a.id,
        stage2_office_id=office_b.id,
    )

    def _sub(fast_end: bool, reason: str) -> int:
        r = client.post(
            f"/api/student/forms/{form['id']}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps({"reason": reason, "fast_end": fast_end})},
        )
        assert r.status_code == 201
        return r.json()["id"]

    # App 1: stays IN_PROGRESS at office_a
    _sub(False, "Stay at A 1")
    # App 2: stays IN_PROGRESS at office_a
    _sub(False, "Stay at A 2")
    # App 3: office_a is BOTH issuer AND acts twice (REQUEST_CORRECTION -> resubmit -> APPROVE to B)
    app3_id = _sub(False, "Multi history at A")
    assert (
        client.post(
            f"/api/office/applications/{app3_id}/action",
            headers=headers_a,
            json={"action": "REQUEST_CORRECTION", "comment": "Fix detail"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/student/applications/{app3_id}/resubmit",
            headers=student_headers,
            data={
                "answers_json": json.dumps({"reason": "Fixed detail", "fast_end": False})
            },
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/office/applications/{app3_id}/action",
            headers=headers_a,
            json={"action": "APPROVE", "comment": "Send to B"},
        ).status_code
        == 200
    )
    # App 4: fast-tracked APPROVED (issuer is office_a, no office inbox stage)
    _sub(True, "Fast approved")

    # 1. GET /api/student/applications -> total 4 regardless of limit/offset
    r_stu_page = client.get(
        "/api/student/applications?limit=1&offset=1", headers=student_headers
    )
    assert r_stu_page.status_code == 200
    assert len(r_stu_page.json()) == 1
    assert r_stu_page.headers["x-total-count"] == "4"

    r_stu_empty = client.get(
        "/api/student/applications?limit=2&offset=20", headers=student_headers
    )
    assert r_stu_empty.status_code == 200
    assert r_stu_empty.json() == []
    assert r_stu_empty.headers["x-total-count"] == "4"

    # 2. GET /api/office/inbox (office_a has Apps 1 & 2 IN_PROGRESS)
    r_inbox_page = client.get(
        "/api/office/inbox?limit=1&offset=1", headers=headers_a
    )
    assert r_inbox_page.status_code == 200
    assert len(r_inbox_page.json()) == 1
    assert r_inbox_page.headers["x-total-count"] == "2"

    # 3. GET /api/office/applications -> 4 total (App 3 must NOT double-count!)
    r_off_all = client.get("/api/office/applications", headers=headers_a)
    assert r_off_all.status_code == 200
    assert len(r_off_all.json()) == 4
    assert r_off_all.headers["x-total-count"] == "4"

    r_off_page = client.get(
        "/api/office/applications?limit=1&offset=2", headers=headers_a
    )
    assert r_off_page.status_code == 200
    assert len(r_off_page.json()) == 1
    assert r_off_page.headers["x-total-count"] == "4"

    # 4. GET /api/admin/applications -> full filtered total even when limit=1 or offset past end
    r_adm_page = client.get(
        f"/api/admin/applications?student_id={student.id}&limit=1&offset=0",
        headers=admin_headers,
    )
    assert r_adm_page.status_code == 200
    assert len(r_adm_page.json()) == 1
    assert r_adm_page.headers["x-total-count"] == "4"

    r_adm_past = client.get(
        f"/api/admin/applications?student_id={student.id}&limit=10&offset=50",
        headers=admin_headers,
    )
    assert r_adm_past.status_code == 200
    assert r_adm_past.json() == []
    assert r_adm_past.headers["x-total-count"] == "4"

    # 5. CORS Access-Control-Expose-Headers exposes both Content-Disposition and X-Total-Count
    allowed_origin = settings.CORS_ORIGINS[0]
    r_cors = client.get(
        f"/api/admin/applications?student_id={student.id}",
        headers={**admin_headers, "Origin": allowed_origin},
    )
    assert r_cors.status_code == 200
    exposed = {
        h.strip().lower()
        for h in (r_cors.headers.get("access-control-expose-headers") or "").split(",")
        if h.strip()
    }
    assert "content-disposition" in exposed
    assert "x-total-count" in exposed


def test_cache_control_no_store_on_health_and_auth_endpoints(
    client: TestClient,
    dept_office_bundle,
    monkeypatch,
    tmp_path: Path,
):
    dept, _, _ = dept_office_bundle

    # /health (200)
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    r_health_ok = client.get("/health")
    assert r_health_ok.status_code == 200
    assert r_health_ok.headers.get("cache-control") == "no-store"

    # /health (503)
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path / "missing_dir"))
    r_health_err = client.get("/health")
    assert r_health_err.status_code == 503
    assert r_health_err.headers.get("cache-control") == "no-store"

    # POST /api/auth/signup/student (201)
    suffix = uuid4().hex[:8].upper()
    roll = f"CC{suffix}"
    r_signup = client.post(
        "/api/auth/signup/student",
        json={
            "roll_number": roll,
            "email": f"cc_{suffix.lower()}@test.local",
            "full_name": "Cache Control Student",
            "password": "password123",
            "department_id": dept.id,
            "academic_year": 1,
        },
    )
    assert r_signup.status_code == 201
    assert r_signup.headers.get("cache-control") == "no-store"

    # POST /api/auth/login (200)
    r_login = client.post(
        "/api/auth/login",
        json={"identifier": roll, "password": "password123"},
    )
    assert r_login.status_code == 200
    assert r_login.headers.get("cache-control") == "no-store"
    tok_headers = {"Authorization": f"Bearer {r_login.json()['access_token']}"}

    # GET /api/auth/me (200)
    r_me = client.get("/api/auth/me", headers=tok_headers)
    assert r_me.status_code == 200
    assert r_me.headers.get("cache-control") == "no-store"

    # POST /api/auth/change-password (200)
    r_cp = client.post(
        "/api/auth/change-password",
        headers=tok_headers,
        json={"current_password": "password123", "new_password": "newpassword123"},
    )
    assert r_cp.status_code == 200
    assert r_cp.headers.get("cache-control") == "no-store"


def test_admin_read_access_to_forms(
    client: TestClient,
    admin_headers: dict[str, str],
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    office_a, _, headers_a = dept_office_bundle
    office_b, _, headers_b = second_office_bundle
    _, student_headers = student_bundle

    # Create draft & published/open & published/closed forms across two offices
    r_a_draft = client.post(
        "/api/forms",
        headers=headers_a,
        json={
            "title": "Office A Draft",
            "fields_schema": [
                {"id": "reason", "label": "Reason", "type": "text", "required": True}
            ],
        },
    )
    assert r_a_draft.status_code == 201
    a_draft_id = r_a_draft.json()["id"]

    a_pub_closed = _publish_two_stage_form(
        client,
        headers_a,
        title="Office A Closed",
        stage1_office_id=office_a.id,
        stage2_office_id=office_b.id,
    )
    assert (
        client.patch(
            f"/api/forms/{a_pub_closed['id']}/status",
            headers=headers_a,
            json={"is_closed": True},
        ).status_code
        == 200
    )

    b_pub_open = _publish_two_stage_form(
        client,
        headers_b,
        title="Office B Open",
        stage1_office_id=office_b.id,
        stage2_office_id=office_a.id,
    )

    # ADMIN sees forms from both offices
    r_admin_all = client.get("/api/forms", headers=admin_headers)
    assert r_admin_all.status_code == 200
    all_ids = {f["id"] for f in r_admin_all.json()}
    assert {a_draft_id, a_pub_closed["id"], b_pub_open["id"]}.issubset(all_ids)

    # ADMIN filters by office_id, is_published, and is_closed
    assert {
        f["id"]
        for f in client.get(
            f"/api/forms?office_id={office_a.id}", headers=admin_headers
        ).json()
    } == {a_pub_closed["id"], a_draft_id}
    assert {
        f["id"]
        for f in client.get(
            f"/api/forms?office_id={office_a.id}&is_published=true",
            headers=admin_headers,
        ).json()
    } == {a_pub_closed["id"]}
    assert {
        f["id"]
        for f in client.get(
            f"/api/forms?office_id={office_a.id}&is_published=false",
            headers=admin_headers,
        ).json()
    } == {a_draft_id}
    assert {
        f["id"]
        for f in client.get(
            f"/api/forms?office_id={office_a.id}&is_closed=true",
            headers=admin_headers,
        ).json()
    } == {a_pub_closed["id"]}
    assert {
        f["id"]
        for f in client.get(
            f"/api/forms?office_id={office_b.id}&is_published=true&is_closed=false",
            headers=admin_headers,
        ).json()
    } == {b_pub_open["id"]}

    # ADMIN reads full form detail across offices (both draft and published)
    r_det_draft = client.get(f"/api/forms/{a_draft_id}", headers=admin_headers)
    assert r_det_draft.status_code == 200
    assert r_det_draft.json()["id"] == a_draft_id
    assert r_det_draft.json()["is_published"] is False

    r_det_b = client.get(f"/api/forms/{b_pub_open['id']}", headers=admin_headers)
    assert r_det_b.status_code == 200
    assert len(r_det_b.json()["nodes"]) == 4
    assert len(r_det_b.json()["edges"]) == 4

    assert client.get("/api/forms/99999999", headers=admin_headers).status_code == 404

    # ADMIN cannot mutate forms (only PATCH /status allows ADMIN)
    assert (
        client.post(
            "/api/forms",
            headers=admin_headers,
            json={"title": "Blocked Admin Create", "fields_schema": []},
        ).status_code
        == 403
    )
    assert (
        client.put(
            f"/api/forms/{a_draft_id}",
            headers=admin_headers,
            json={"title": "Blocked", "fields_schema": []},
        ).status_code
        == 403
    )
    assert client.delete(f"/api/forms/{a_draft_id}", headers=admin_headers).status_code == 403
    assert (
        client.post(
            f"/api/forms/{a_draft_id}/publish", headers=admin_headers
        ).status_code
        == 403
    )

    # OFFICE remains strictly scoped to own office; 403 on other office_id or detail
    assert (
        client.get(
            f"/api/forms?office_id={office_b.id}", headers=headers_a
        ).status_code
        == 403
    )
    assert {
        f["id"]
        for f in client.get(
            f"/api/forms?office_id={office_a.id}", headers=headers_a
        ).json()
    } == {a_pub_closed["id"], a_draft_id}
    assert (
        client.get(f"/api/forms/{b_pub_open['id']}", headers=headers_a).status_code
        == 403
    )

    # STUDENT blocked from both list and detail -> 403
    assert client.get("/api/forms", headers=student_headers).status_code == 403
    assert (
        client.get(
            f"/api/forms/{b_pub_open['id']}", headers=student_headers
        ).status_code
        == 403
    )


def test_lifespan_seed_admin_integrity_race_guard(monkeypatch, tmp_path: Path):
    state = {"added": 0, "rolled_back": False, "closed": False}

    class _RacingSession:
        def query(self, model):
            class _EmptyQuery:
                def filter(self, *args, **kwargs):
                    return self

                def first(self):
                    return None

            return _EmptyQuery()

        def add(self, obj):
            state["added"] += 1

        def commit(self):
            raise IntegrityError(
                "INSERT INTO users ...",
                {},
                Exception("duplicate key value violates unique constraint"),
            )

        def rollback(self):
            state["rolled_back"] = True

        def close(self):
            state["closed"] = True

    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    monkeypatch.setattr(settings, "SEED_ADMIN_EMAIL", "admin-race@test.local")
    monkeypatch.setattr(settings, "SEED_ADMIN_PASSWORD", "race-password-123")
    monkeypatch.setattr("app.main.SessionLocal", lambda: _RacingSession())

    async def _run_lifespan():
        async with lifespan(app):
            pass

    asyncio.run(_run_lifespan())
    assert state["added"] == 1
    assert state["rolled_back"] is True
    assert state["closed"] is True


def test_login_constant_time_verify_password_guard(
    client: TestClient,
    dept_office_bundle,
    student_factory,
    monkeypatch,
):
    dept, _, _ = dept_office_bundle
    inactive_student, _ = student_factory(
        department_id=dept.id,
        academic_year=2,
        password="studentpass123",
        is_active=False,
    )

    calls: list[tuple[str, str]] = []

    def _spy_verify(plain: str, hashed: str) -> bool:
        calls.append((plain, hashed))
        return verify_password(plain, hashed)

    monkeypatch.setattr(auth_router, "verify_password", _spy_verify)

    # 1. Unknown email still executes verify_password against cached dummy hash
    calls.clear()
    r_unknown_email = client.post(
        "/api/auth/login",
        json={"identifier": "nobody@test.local", "password": "wrongpassword"},
    )
    assert r_unknown_email.status_code == 401
    assert r_unknown_email.json()["detail"] == "Invalid credentials"
    assert len(calls) == 1
    assert calls[0] == ("wrongpassword", get_dummy_password_hash())

    # 2. Unknown roll number still executes verify_password against cached dummy hash
    calls.clear()
    r_unknown_roll = client.post(
        "/api/auth/login",
        json={"identifier": "UNKNOWN9999", "password": "wrongpassword"},
    )
    assert r_unknown_roll.status_code == 401
    assert r_unknown_roll.json()["detail"] == "Invalid credentials"
    assert len(calls) == 1
    assert calls[0] == ("wrongpassword", get_dummy_password_hash())

    # 3. Inactive student still verifies password before returning 401
    calls.clear()
    r_inactive = client.post(
        "/api/auth/login",
        json={"identifier": inactive_student.roll_number, "password": "studentpass123"},
    )
    assert r_inactive.status_code == 401
    assert r_inactive.json()["detail"] == "Invalid credentials"
    assert len(calls) == 1
    assert calls[0][0] == "studentpass123"
