import json
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event, func, select
from sqlalchemy.orm import Session

from app.auth import hash_password
from app.models import Application, ApplicationHistory, User
from app.routers.applications_router import _build_routing_context
from tests.conftest import auth_headers_for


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


def _submit_app(
    client: TestClient, student_headers: dict[str, str], form_id: int, answers: dict
) -> dict:
    resp = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps(answers)},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_build_routing_context_student_metadata_precedence(student_bundle):
    student, _ = student_bundle
    ctx = _build_routing_context(
        {
            "amount": 500,
            "student.academic_year": 999,
            "student.department_id": 999,
        },
        student,
    )
    assert ctx["amount"] == 500
    assert ctx["student.academic_year"] == student.academic_year
    assert ctx["student.department_id"] == student.department_id


def test_intermediate_node_conditional_branching_and_inbox_updates(
    client: TestClient,
    office_factory,
    student_factory,
):
    office_a, _, headers_a = office_factory(office_type="DEPARTMENT")
    office_b, _, headers_b = office_factory(office_type="ADMIN_OFFICE")
    office_c, _, headers_c = office_factory(office_type="DEPARTMENT")
    office_d, _, headers_d = office_factory(office_type="ADMIN_OFFICE")

    # Students: baseline (office_a, y2), target dept (office_c, y2), year 4 (office_a, y4)
    _, headers_stu_base = student_factory(department_id=office_a.id, academic_year=2)
    _, headers_stu_target_dept = student_factory(
        department_id=office_c.id, academic_year=2
    )
    _, headers_stu_y4 = student_factory(department_id=office_a.id, academic_year=4)

    form = _publish_form(
        client,
        headers_a,
        title="Multi-Stage Conditional Form",
        fields_schema=[
            {"id": "amount", "label": "Amount", "type": "number", "required": True}
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "stage_a", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "stage_b", "node_type": "OFFICE", "office_id": office_b.id},
            {"client_id": "stage_c", "node_type": "OFFICE", "office_id": office_c.id},
            {"client_id": "stage_d", "node_type": "OFFICE", "office_id": office_d.id},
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
            {
                "source_client_id": "stage_a",
                "target_client_id": "stage_c",
                "priority": 2,
                "condition": {
                    "field": "student.department_id",
                    "op": "==",
                    "value": office_c.id,
                },
            },
            {
                "source_client_id": "stage_a",
                "target_client_id": "stage_d",
                "priority": 3,
                "condition": {
                    "field": "student.academic_year",
                    "op": "==",
                    "value": 4,
                },
            },
            {"source_client_id": "stage_a", "target_client_id": "e"},
            {"source_client_id": "stage_b", "target_client_id": "e"},
            {"source_client_id": "stage_c", "target_client_id": "e"},
            {"source_client_id": "stage_d", "target_client_id": "e"},
        ],
    )
    node_by_office = {
        n["office_id"]: n["id"] for n in form["nodes"] if n["node_type"] == "OFFICE"
    }

    app_high = _submit_app(client, headers_stu_base, form["id"], {"amount": 1500})
    app_dept = _submit_app(
        client, headers_stu_target_dept, form["id"], {"amount": 100}
    )
    app_year4 = _submit_app(client, headers_stu_y4, form["id"], {"amount": 100})
    app_direct_end = _submit_app(client, headers_stu_base, form["id"], {"amount": 100})

    # 1. amount >= 1000 -> routes to Office B
    r_b = client.post(
        f"/api/office/applications/{app_high['id']}/action",
        headers=headers_a,
        json={"action": "APPROVE"},
    )
    assert r_b.status_code == 200
    d_b = r_b.json()
    assert d_b["status"] == "IN_PROGRESS"
    assert d_b["current_office_id"] == office_b.id
    assert d_b["current_node_id"] == node_by_office[office_b.id]
    assert d_b["completed_at"] is None

    # Removed from Office A inbox, added to Office B inbox, kept in Office A applications
    assert app_high["id"] not in {
        x["id"] for x in client.get("/api/office/inbox", headers=headers_a).json()
    }
    assert app_high["id"] in {
        x["id"] for x in client.get("/api/office/inbox", headers=headers_b).json()
    }
    assert app_high["id"] in {
        x["id"]
        for x in client.get("/api/office/applications", headers=headers_a).json()
    }

    # 2. student.department_id == office_c.id -> routes to Office C
    r_c = client.post(
        f"/api/office/applications/{app_dept['id']}/action",
        headers=headers_a,
        json={"action": "APPROVE", "comment": "   "},
    )
    assert r_c.status_code == 200
    assert r_c.json()["current_office_id"] == office_c.id
    assert r_c.json()["current_node_id"] == node_by_office[office_c.id]
    assert r_c.json()["history"][-1]["comment"] is None

    # 3. student.academic_year == 4 -> routes to Office D
    r_d = client.post(
        f"/api/office/applications/{app_year4['id']}/action",
        headers=headers_a,
        json={"action": "APPROVE", "comment": "  Verified  "},
    )
    assert r_d.status_code == 200
    assert r_d.json()["current_office_id"] == office_d.id
    assert r_d.json()["current_node_id"] == node_by_office[office_d.id]
    assert r_d.json()["history"][-1]["comment"] == "Verified"

    # 4. Fallback Office A -> END directly sets APPROVED and completed_at
    r_end = client.post(
        f"/api/office/applications/{app_direct_end['id']}/action",
        headers=headers_a,
        json={"action": "APPROVE"},
    )
    assert r_end.status_code == 200
    d_end = r_end.json()
    assert d_end["status"] == "APPROVED"
    assert d_end["current_node_id"] is None
    assert d_end["current_office_id"] is None
    assert d_end["completed_at"] is not None

    # 5. Final approval by Office B -> full chronological history
    r_final = client.post(
        f"/api/office/applications/{app_high['id']}/action",
        headers=headers_b,
        json={"action": "APPROVE", "comment": "  Final sign-off  "},
    )
    assert r_final.status_code == 200
    d_final = r_final.json()
    assert d_final["status"] == "APPROVED"
    assert d_final["current_node_id"] is None
    assert d_final["completed_at"] is not None
    assert [h["action"] for h in d_final["history"]] == [
        "SUBMITTED",
        "APPROVED",
        "APPROVED",
    ]
    assert d_final["history"][1]["comment"] is None
    assert d_final["history"][2]["comment"] == "Final sign-off"


def test_reject_and_request_correction_flows(
    client: TestClient,
    dept_office_bundle,
    student_bundle,
):
    office_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form = _publish_form(
        client,
        headers_a,
        title="Review Outcomes Form",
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
    stage_node_id = next(
        n["id"] for n in form["nodes"] if n["node_type"] == "OFFICE"
    )

    app_reject = _submit_app(client, student_headers, form["id"], {"note": "Bad"})
    app_corr = _submit_app(client, student_headers, form["id"], {"note": "Fix"})

    # REJECT flow
    r_rej = client.post(
        f"/api/office/applications/{app_reject['id']}/action",
        headers=headers_a,
        json={"action": "REJECT", "comment": "  Missing signature  "},
    )
    assert r_rej.status_code == 200
    d_rej = r_rej.json()
    assert d_rej["status"] == "REJECTED"
    assert d_rej["current_node_id"] is None
    assert d_rej["completed_at"] is not None
    assert [h["action"] for h in d_rej["history"]] == ["SUBMITTED", "REJECTED"]
    assert d_rej["history"][1]["comment"] == "Missing signature"
    assert app_reject["id"] not in {
        x["id"] for x in client.get("/api/office/inbox", headers=headers_a).json()
    }

    # REQUEST_CORRECTION flow
    r_corr = client.post(
        f"/api/office/applications/{app_corr['id']}/action",
        headers=headers_a,
        json={"action": "REQUEST_CORRECTION", "comment": "  Clarify amount  "},
    )
    assert r_corr.status_code == 200
    d_corr = r_corr.json()
    assert d_corr["status"] == "CORRECTION_REQUIRED"
    assert d_corr["current_node_id"] == stage_node_id
    assert d_corr["current_office_id"] == office_a.id
    assert d_corr["completed_at"] is None
    assert [h["action"] for h in d_corr["history"]] == [
        "SUBMITTED",
        "CORRECTION_REQUESTED",
    ]
    assert d_corr["history"][1]["comment"] == "Clarify amount"
    assert app_corr["id"] not in {
        x["id"] for x in client.get("/api/office/inbox", headers=headers_a).json()
    }
    assert app_corr["id"] in {
        x["id"]
        for x in client.get("/api/office/applications", headers=headers_a).json()
    }


def test_approve_issues_for_update_row_lock(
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
        title="Lock Check Form",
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
    app = _submit_app(client, student_headers, form["id"], {"note": "Lock test"})

    db_session.expire_all()
    conn = db_session.connection()
    executed_sql: list[str] = []

    def _on_sql(conn, cursor, statement, parameters, context, executemany):
        executed_sql.append(statement)

    event.listen(conn, "before_cursor_execute", _on_sql)
    try:
        resp = client.post(
            f"/api/office/applications/{app['id']}/action",
            headers=headers_a,
            json={"action": "APPROVE"},
        )
    finally:
        event.remove(conn, "before_cursor_execute", _on_sql)

    assert resp.status_code == 200
    assert any("FOR UPDATE" in sql.upper() for sql in executed_sql)


def test_conflicts_idor_zero_side_effects_rbac_and_validation(
    client: TestClient,
    db_session: Session,
    office_factory,
    admin_headers: dict[str, str],
    student_bundle,
):
    office_issuer, _, headers_issuer = office_factory(office_type="DEPARTMENT")
    office_b, _, headers_b = office_factory(office_type="ADMIN_OFFICE")
    office_unrelated, _, headers_unrelated = office_factory(office_type="ADMIN_OFFICE")
    _, student_headers = student_bundle

    # Form issued by office_issuer with two-stage DAG: office_issuer -> office_b -> END
    form = _publish_form(
        client,
        headers_issuer,
        title="Matrix Guard Form",
        fields_schema=[{"id": "note", "label": "Note", "type": "text", "required": True}],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {
                "client_id": "st1",
                "node_type": "OFFICE",
                "office_id": office_issuer.id,
            },
            {"client_id": "st2", "node_type": "OFFICE", "office_id": office_b.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "st2"},
            {"source_client_id": "st2", "target_client_id": "e"},
        ],
    )

    def _assert_unchanged(app_id: int, status_val: str, node_id: int | None, hist_len: int):
        db_session.expire_all()
        row = db_session.get(Application, app_id)
        assert row.status == status_val
        assert row.current_node_id == node_id
        hist_count = db_session.scalar(
            select(func.count())
            .select_from(ApplicationHistory)
            .where(ApplicationHistory.application_id == app_id)
        )
        assert hist_count == hist_len

    # App 1: forwarded from issuer to office_b (still IN_PROGRESS at office_b)
    app1 = _submit_app(client, student_headers, form["id"], {"note": "At B"})
    r_fwd = client.post(
        f"/api/office/applications/{app1['id']}/action",
        headers=headers_issuer,
        json={"action": "APPROVE"},
    )
    assert r_fwd.status_code == 200
    b_node_id = r_fwd.json()["current_node_id"]

    # Issuing office & unrelated office trying to act while at office_b -> 403, no side effects
    for blocked_headers in (headers_issuer, headers_unrelated):
        r_403 = client.post(
            f"/api/office/applications/{app1['id']}/action",
            headers=blocked_headers,
            json={"action": "APPROVE"},
        )
        assert r_403.status_code == 403
        _assert_unchanged(app1["id"], "IN_PROGRESS", b_node_id, 2)

    # Finalize App 1 at office_b -> APPROVED
    assert (
        client.post(
            f"/api/office/applications/{app1['id']}/action",
            headers=headers_b,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )

    # Issuer / past stage double-acting on finalized APPROVED -> 409; unrelated -> 403
    for involved_headers in (headers_issuer, headers_b):
        assert (
            client.post(
                f"/api/office/applications/{app1['id']}/action",
                headers=involved_headers,
                json={"action": "APPROVE"},
            ).status_code
            == 409
        )
        _assert_unchanged(app1["id"], "APPROVED", None, 3)

    assert (
        client.post(
            f"/api/office/applications/{app1['id']}/action",
            headers=headers_unrelated,
            json={"action": "APPROVE"},
        ).status_code
        == 403
    )
    _assert_unchanged(app1["id"], "APPROVED", None, 3)

    # App 2: CORRECTION_REQUIRED at office_issuer
    app2 = _submit_app(client, student_headers, form["id"], {"note": "Needs fix"})
    r_corr = client.post(
        f"/api/office/applications/{app2['id']}/action",
        headers=headers_issuer,
        json={"action": "REQUEST_CORRECTION", "comment": "Fix note"},
    )
    assert r_corr.status_code == 200
    corr_node_id = r_corr.json()["current_node_id"]

    # Same office acting while CORRECTION_REQUIRED -> 409; other/unrelated -> 403
    assert (
        client.post(
            f"/api/office/applications/{app2['id']}/action",
            headers=headers_issuer,
            json={"action": "APPROVE"},
        ).status_code
        == 409
    )
    _assert_unchanged(app2["id"], "CORRECTION_REQUIRED", corr_node_id, 2)

    for other_headers in (headers_b, headers_unrelated):
        assert (
            client.post(
                f"/api/office/applications/{app2['id']}/action",
                headers=other_headers,
                json={"action": "APPROVE"},
            ).status_code
            == 403
        )
        _assert_unchanged(app2["id"], "CORRECTION_REQUIRED", corr_node_id, 2)

    # App 3: REJECTED at office_issuer -> unrelated office still gets 403 (never leaks 409)
    app3 = _submit_app(client, student_headers, form["id"], {"note": "Reject me"})
    assert (
        client.post(
            f"/api/office/applications/{app3['id']}/action",
            headers=headers_issuer,
            json={"action": "REJECT", "comment": "Denied"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/office/applications/{app3['id']}/action",
            headers=headers_issuer,
            json={"action": "REJECT", "comment": "Again"},
        ).status_code
        == 409
    )
    assert (
        client.post(
            f"/api/office/applications/{app3['id']}/action",
            headers=headers_unrelated,
            json={"action": "APPROVE"},
        ).status_code
        == 403
    )
    _assert_unchanged(app3["id"], "REJECTED", None, 2)

    # Nonexistent ID -> 404
    assert (
        client.post(
            "/api/office/applications/9999999/action",
            headers=headers_issuer,
            json={"action": "APPROVE"},
        ).status_code
        == 404
    )

    # Unlinked OFFICE user (office_id=None) -> 403
    unlinked = User(
        email=f"unlinked_act_{uuid4().hex[:8]}@test.local",
        full_name="Unlinked Office",
        password_hash=hash_password("officepass123"),
        role="OFFICE",
        office_id=None,
        is_active=True,
    )
    db_session.add(unlinked)
    db_session.commit()
    db_session.refresh(unlinked)
    assert (
        client.post(
            f"/api/office/applications/{app1['id']}/action",
            headers=auth_headers_for(unlinked),
            json={"action": "APPROVE"},
        ).status_code
        == 403
    )

    # STUDENT and ADMIN -> 403
    for role_headers in (student_headers, admin_headers):
        assert (
            client.post(
                f"/api/office/applications/{app1['id']}/action",
                headers=role_headers,
                json={"action": "APPROVE"},
            ).status_code
            == 403
        )

    # Payload validation -> 422
    bad_payloads = [
        {"action": "APPROVED"},
        {"action": "REJECT"},
        {"action": "REJECT", "comment": "   "},
        {"action": "REQUEST_CORRECTION"},
        {"action": "REQUEST_CORRECTION", "comment": "   "},
        {"action": "APPROVE", "comment": "a" * 2001},
    ]
    for bad in bad_payloads:
        assert (
            client.post(
                f"/api/office/applications/{app1['id']}/action",
                headers=headers_issuer,
                json=bad,
            ).status_code
            == 422
        )
