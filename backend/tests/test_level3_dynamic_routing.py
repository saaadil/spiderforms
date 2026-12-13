import json
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Office

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"


def _create_draft(
    client: TestClient,
    headers: dict[str, str],
    *,
    title: str,
    fields_schema: list[dict],
) -> int:
    resp = client.post(
        "/api/forms",
        headers=headers,
        json={
            "title": title,
            "fields_schema": fields_schema,
            "target_departments": None,
            "target_years": None,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def _save_and_publish(
    client: TestClient,
    headers: dict[str, str],
    form_id: int,
    *,
    nodes: list[dict],
    edges: list[dict],
) -> None:
    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers,
        json={"nodes": nodes, "edges": edges},
    )
    assert r_wf.status_code == 200, r_wf.text
    r_pub = client.post(f"/api/forms/{form_id}/publish", headers=headers)
    assert r_pub.status_code == 200, r_pub.text


def test_hostel_vacation_dynamic_department_routing_lifecycle(
    client: TestClient,
    db_session: Session,
    office_factory,
    student_factory,
    admin_headers: dict[str, str],
    monkeypatch,
    tmp_path: Path,
):
    """End-to-end induction scenario: Hostel Vacation Form with STUDENT_DEPARTMENT dynamic stage."""
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    cse_office, _, cse_headers = office_factory(name="CSE Dept", office_type="DEPARTMENT")
    ice_office, _, ice_headers = office_factory(name="ICE Dept", office_type="DEPARTMENT")
    hostel_office, _, hostel_headers = office_factory(
        name="Hostel Office", office_type="ADMIN_OFFICE"
    )
    unrelated_office, _, unrelated_headers = office_factory(
        name="Library Office", office_type="ADMIN_OFFICE"
    )

    cse_yr1, cse_yr1_headers = student_factory(
        department_id=cse_office.id, academic_year=1
    )
    ice_yr1, ice_yr1_headers = student_factory(
        department_id=ice_office.id, academic_year=1
    )
    cse_yr3, cse_yr3_headers = student_factory(
        department_id=cse_office.id, academic_year=3
    )

    fields_schema = [
        {"id": "reason", "label": "Vacation Reason", "type": "text", "required": True},
        {"id": "proof", "label": "Hostel ID Copy", "type": "file", "required": True},
    ]
    form_id = _create_draft(
        client,
        hostel_headers,
        title="Hostel Vacation Form",
        fields_schema=fields_schema,
    )

    _save_and_publish(
        client,
        hostel_headers,
        form_id,
        nodes=[
            {"client_id": "start", "node_type": "START", "office_id": None, "pos_x": 0, "pos_y": 0},
            {
                "client_id": "dyn_dept",
                "node_type": "STUDENT_DEPARTMENT",
                "office_id": None,
                "pos_x": 200,
                "pos_y": 0,
            },
            {
                "client_id": "hostel",
                "node_type": "OFFICE",
                "office_id": hostel_office.id,
                "pos_x": 400,
                "pos_y": 0,
            },
            {"client_id": "end", "node_type": "END", "office_id": None, "pos_x": 600, "pos_y": 0},
        ],
        edges=[
            {
                "source_client_id": "start",
                "target_client_id": "dyn_dept",
                "priority": 1,
                "condition": {"field": "student.academic_year", "op": "==", "value": 1},
            },
            {
                "source_client_id": "start",
                "target_client_id": "hostel",
                "priority": 0,
                "condition": None,
            },
            {
                "source_client_id": "dyn_dept",
                "target_client_id": "hostel",
                "priority": 0,
                "condition": None,
            },
            {
                "source_client_id": "hostel",
                "target_client_id": "end",
                "priority": 0,
                "condition": None,
            },
        ],
    )

    def _submit(student_headers: dict[str, str], reason: str) -> dict:
        resp = client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=student_headers,
            data={
                "answers_json": json.dumps({"reason": reason}),
                "file_field_ids": ["proof"],
            },
            files=[("files", ("hostel_id.pdf", PDF_BYTES, "application/pdf"))],
        )
        assert resp.status_code == 201, resp.text
        return resp.json()

    app_cse1 = _submit(cse_yr1_headers, "Summer break home")
    app_ice1 = _submit(ice_yr1_headers, "End-sem vacation")
    app_cse3 = _submit(cse_yr3_headers, "Third year internship leave")

    # 1st-year students land in their respective department offices dynamically
    assert app_cse1["status"] == "IN_PROGRESS"
    assert app_cse1["current_office_id"] == cse_office.id
    assert app_cse1["current_office_name"] == cse_office.name

    assert app_ice1["status"] == "IN_PROGRESS"
    assert app_ice1["current_office_id"] == ice_office.id
    assert app_ice1["current_office_name"] == ice_office.name

    # 3rd-year student skips department and goes directly to Hostel Office
    assert app_cse3["status"] == "IN_PROGRESS"
    assert app_cse3["current_office_id"] == hostel_office.id
    assert app_cse3["current_office_name"] == hostel_office.name

    # Inbox isolation: CSE sees only CSE yr1; ICE sees only ICE yr1; Hostel sees only CSE yr3
    cse_inbox = client.get("/api/office/inbox", headers=cse_headers).json()
    assert [row["id"] for row in cse_inbox] == [app_cse1["id"]]

    ice_inbox = client.get("/api/office/inbox", headers=ice_headers).json()
    assert [row["id"] for row in ice_inbox] == [app_ice1["id"]]

    hostel_inbox = client.get("/api/office/inbox", headers=hostel_headers).json()
    assert [row["id"] for row in hostel_inbox] == [app_cse3["id"]]

    # Document RBAC at dynamic stage
    cse_doc_id = app_cse1["documents"][0]["id"]
    assert client.get(f"/api/documents/{cse_doc_id}/download", headers=cse_headers).status_code == 200
    assert client.get(f"/api/documents/{cse_doc_id}/download", headers=ice_headers).status_code == 403
    assert client.get(f"/api/documents/{cse_doc_id}/download", headers=unrelated_headers).status_code == 403

    # Admin stats & office filter reflect dynamic routing cleanly
    admin_stats = client.get("/api/admin/stats", headers=admin_headers).json()
    stats_by_office = {row["office_id"]: row for row in admin_stats["office_stats"]}
    assert stats_by_office[cse_office.id]["pending_inbox"] == 1
    assert stats_by_office[ice_office.id]["pending_inbox"] == 1
    assert stats_by_office[hostel_office.id]["pending_inbox"] == 1
    assert stats_by_office[hostel_office.id]["issued_applications"] == 3

    admin_cse_apps = client.get(
        f"/api/admin/applications?office_id={cse_office.id}", headers=admin_headers
    ).json()
    assert [row["id"] for row in admin_cse_apps] == [app_cse1["id"]]

    # Deactivating CSE office is blocked while an in-flight app sits at dynamic CSE stage
    r_deact_blocked = client.patch(
        f"/api/admin/offices/{cse_office.id}/status",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert r_deact_blocked.status_code == 409

    # CSE cannot act on ICE's application, nor can Hostel act prematurely on app_cse1
    assert (
        client.post(
            f"/api/office/applications/{app_ice1['id']}/action",
            headers=cse_headers,
            json={"action": "APPROVE"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/office/applications/{app_cse1['id']}/action",
            headers=hostel_headers,
            json={"action": "APPROVE"},
        ).status_code
        == 403
    )

    # CSE requests correction -> app stays dynamically bound to CSE while CORRECTION_REQUIRED
    r_corr = client.post(
        f"/api/office/applications/{app_cse1['id']}/action",
        headers=cse_headers,
        json={"action": "REQUEST_CORRECTION", "comment": "Specify travel dates"},
    )
    assert r_corr.status_code == 200, r_corr.text
    corr_data = r_corr.json()
    assert corr_data["status"] == "CORRECTION_REQUIRED"
    assert corr_data["current_office_id"] == cse_office.id
    assert corr_data["current_office_name"] == cse_office.name

    # Student resubmits -> returns to CSE inbox (dynamic stage preserved)
    r_resub = client.post(
        f"/api/student/applications/{app_cse1['id']}/resubmit",
        headers=cse_yr1_headers,
        data={
            "answers_json": json.dumps({"reason": "Summer break May 10 - Jul 20"}),
            "comment": "Added exact dates",
        },
    )
    assert r_resub.status_code == 200, r_resub.text
    assert r_resub.json()["status"] == "IN_PROGRESS"
    assert r_resub.json()["current_office_id"] == cse_office.id

    # CSE approves -> advances to Hostel Office
    r_cse_ok = client.post(
        f"/api/office/applications/{app_cse1['id']}/action",
        headers=cse_headers,
        json={"action": "APPROVE", "comment": "Department cleared"},
    )
    assert r_cse_ok.status_code == 200, r_cse_ok.text
    after_cse = r_cse_ok.json()
    assert after_cse["status"] == "IN_PROGRESS"
    assert after_cse["current_office_id"] == hostel_office.id
    assert after_cse["current_office_name"] == hostel_office.name

    # CSE no longer has app_cse1 in inbox, but retains access in archive due to history
    assert client.get("/api/office/inbox", headers=cse_headers).json() == []
    cse_archive = client.get("/api/office/applications", headers=cse_headers).json()
    assert [row["id"] for row in cse_archive] == [app_cse1["id"]]
    assert (
        client.get(
            f"/api/office/applications/{app_cse1['id']}", headers=cse_headers
        ).status_code
        == 200
    )

    # Stats updated: CSE pending_inbox=0, actions_taken=2 (REQUEST_CORRECTION + APPROVE)
    stats_after = client.get("/api/admin/stats", headers=admin_headers).json()
    by_office_after = {row["office_id"]: row for row in stats_after["office_stats"]}
    assert by_office_after[cse_office.id]["pending_inbox"] == 0
    assert by_office_after[cse_office.id]["actions_taken"] == 2
    assert by_office_after[hostel_office.id]["pending_inbox"] == 2

    # Zero N+1 verification on inbox and admin/stats
    query_count = 0

    def _count_queries(_conn, _cursor, _stmt, _params, _ctx, _executemany):
        nonlocal query_count
        query_count += 1

    bind = db_session.get_bind()
    event.listen(bind, "before_cursor_execute", _count_queries)
    try:
        query_count = 0
        r_inbox = client.get("/api/office/inbox", headers=hostel_headers)
        assert r_inbox.status_code == 200
        assert len(r_inbox.json()) == 2
        assert query_count <= 3

        db_session.expire_all()
        query_count = 0
        r_stats = client.get("/api/admin/stats", headers=admin_headers)
        assert r_stats.status_code == 200
        stats_queries_before = query_count
        assert stats_queries_before <= 12

        # Adding more dynamic applications keeps query count constant (zero N+1)
        _submit(ice_yr1_headers, "Extra app for O(1) check")
        db_session.expire_all()
        query_count = 0
        assert client.get("/api/office/inbox", headers=hostel_headers).status_code == 200
        assert query_count <= 3

        db_session.expire_all()
        query_count = 0
        assert client.get("/api/admin/stats", headers=admin_headers).status_code == 200
        assert query_count == stats_queries_before
    finally:
        event.remove(bind, "before_cursor_execute", _count_queries)

    # Hostel Office approves -> COMPLETED APPROVED, current_office cleared
    r_final = client.post(
        f"/api/office/applications/{app_cse1['id']}/action",
        headers=hostel_headers,
        json={"action": "APPROVE", "comment": "Room vacated cleanly"},
    )
    assert r_final.status_code == 200, r_final.text
    final_data = r_final.json()
    assert final_data["status"] == "APPROVED"
    assert final_data["current_node_id"] is None
    assert final_data["current_office_id"] is None
    assert final_data["current_office_name"] is None
    assert [h["stage_office_name"] for h in final_data["history"]] == [
        None,
        cse_office.name,
        None,
        cse_office.name,
        hostel_office.name,
    ]
    # Once no in-flight applications remain at CSE's dynamic stage, deactivating CSE is allowed
    r_deact_ok = client.patch(
        f"/api/admin/offices/{cse_office.id}/status",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert r_deact_ok.status_code == 200
    assert cse_yr1.id != ice_yr1.id


def test_dynamic_only_workflow_without_fixed_office_node(
    client: TestClient,
    office_factory,
    student_factory,
):
    """A workflow whose only stage is STUDENT_DEPARTMENT can save, publish, route, and complete."""
    dept_a, _, dept_a_headers = office_factory(name="ECE Dept", office_type="DEPARTMENT")
    issuer_admin, _, issuer_headers = office_factory(
        name="Academic Section", office_type="ADMIN_OFFICE"
    )
    _, student_headers = student_factory(department_id=dept_a.id, academic_year=2)

    form_id = _create_draft(
        client,
        issuer_headers,
        title="Bonafide Dept Only",
        fields_schema=[
            {"id": "purpose", "label": "Purpose", "type": "text", "required": True}
        ],
    )
    _save_and_publish(
        client,
        issuer_headers,
        form_id,
        nodes=[
            {"client_id": "s", "node_type": "START", "office_id": None, "pos_x": 0, "pos_y": 0},
            {
                "client_id": "d",
                "node_type": "STUDENT_DEPARTMENT",
                "office_id": None,
                "pos_x": 200,
                "pos_y": 0,
            },
            {"client_id": "e", "node_type": "END", "office_id": None, "pos_x": 400, "pos_y": 0},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "d", "priority": 0, "condition": None},
            {"source_client_id": "d", "target_client_id": "e", "priority": 0, "condition": None},
        ],
    )

    r_sub = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"purpose": "Passport"})},
    )
    assert r_sub.status_code == 201, r_sub.text
    app_data = r_sub.json()
    assert app_data["current_office_id"] == dept_a.id

    r_app = client.post(
        f"/api/office/applications/{app_data['id']}/action",
        headers=dept_a_headers,
        json={"action": "APPROVE"},
    )
    assert r_app.status_code == 200, r_app.text
    assert r_app.json()["status"] == "APPROVED"
    assert r_app.json()["current_office_id"] is None
    assert issuer_admin.id != dept_a.id


def test_inactive_student_department_returns_409_on_dynamic_stage(
    client: TestClient,
    db_session: Session,
    office_factory,
    student_factory,
):
    """Submitting a form that enters STUDENT_DEPARTMENT when student's department is inactive fails cleanly."""
    dept, _, _ = office_factory(name="Dormant Dept", office_type="DEPARTMENT")
    _, _, issuer_headers = office_factory(name="Dean", office_type="ADMIN_OFFICE")
    _, student_headers = student_factory(department_id=dept.id, academic_year=1)

    form_id = _create_draft(
        client,
        issuer_headers,
        title="Dynamic Guard Form",
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True}
        ],
    )
    _save_and_publish(
        client,
        issuer_headers,
        form_id,
        nodes=[
            {"client_id": "s", "node_type": "START", "office_id": None, "pos_x": 0, "pos_y": 0},
            {
                "client_id": "d",
                "node_type": "STUDENT_DEPARTMENT",
                "office_id": None,
                "pos_x": 200,
                "pos_y": 0,
            },
            {"client_id": "e", "node_type": "END", "office_id": None, "pos_x": 400, "pos_y": 0},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "d", "priority": 0, "condition": None},
            {"source_client_id": "d", "target_client_id": "e", "priority": 0, "condition": None},
        ],
    )

    # Mark student's department inactive in DB before submission
    dept_row = db_session.get(Office, dept.id)
    assert dept_row is not None
    dept_row.is_active = False
    db_session.commit()

    r_sub = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"note": "hello"})},
    )
    assert r_sub.status_code == 409
    assert "department" in r_sub.json()["detail"].lower()


def test_compound_and_or_conditions_runtime_routing_and_validation(
    client: TestClient,
    office_factory,
    student_factory,
):
    """Test compound AND/OR runtime routing + schema validation against bad nested rules."""
    dept, _, _ = office_factory(name="MECH Dept", office_type="DEPARTMENT")
    spec_office, _, spec_headers = office_factory(
        name="Special Committee", office_type="ADMIN_OFFICE"
    )
    std_office, _, _ = office_factory(
        name="Standard Desk", office_type="ADMIN_OFFICE"
    )

    _, yr1_headers = student_factory(department_id=dept.id, academic_year=1)
    _, yr2_headers = student_factory(department_id=dept.id, academic_year=2)

    fields_schema = [
        {"id": "amount", "label": "Amount", "type": "number", "required": True},
        {"id": "urgent", "label": "Urgent", "type": "checkbox", "required": True},
        {"id": "notes", "label": "Notes", "type": "text", "required": False},
        {"id": "receipt", "label": "Receipt", "type": "file", "required": False},
    ]

    # 1. Compound AND routing
    and_form_id = _create_draft(
        client, spec_headers, title="AND Form", fields_schema=fields_schema
    )
    base_nodes = [
        {"client_id": "s", "node_type": "START", "office_id": None, "pos_x": 0, "pos_y": 0},
        {
            "client_id": "spec",
            "node_type": "OFFICE",
            "office_id": spec_office.id,
            "pos_x": 200,
            "pos_y": 0,
        },
        {
            "client_id": "std",
            "node_type": "OFFICE",
            "office_id": std_office.id,
            "pos_x": 200,
            "pos_y": 150,
        },
        {"client_id": "e", "node_type": "END", "office_id": None, "pos_x": 400, "pos_y": 0},
    ]
    _save_and_publish(
        client,
        spec_headers,
        and_form_id,
        nodes=base_nodes,
        edges=[
            {
                "source_client_id": "s",
                "target_client_id": "spec",
                "priority": 1,
                "condition": {
                    "logic": "AND",
                    "rules": [
                        {"field": "student.academic_year", "op": "==", "value": 1},
                        {"field": "amount", "op": ">=", "value": 1000},
                    ],
                },
            },
            {"source_client_id": "s", "target_client_id": "std", "priority": 0, "condition": None},
            {"source_client_id": "spec", "target_client_id": "e", "priority": 0, "condition": None},
            {"source_client_id": "std", "target_client_id": "e", "priority": 0, "condition": None},
        ],
    )

    def _submit(form_id: int, headers: dict[str, str], amount: float, urgent: bool) -> int:
        r = client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=headers,
            data={"answers_json": json.dumps({"amount": amount, "urgent": urgent})},
        )
        assert r.status_code == 201, r.text
        return r.json()["current_office_id"]

    assert _submit(and_form_id, yr1_headers, 1200, False) == spec_office.id
    assert _submit(and_form_id, yr1_headers, 500, False) == std_office.id
    assert _submit(and_form_id, yr2_headers, 2000, False) == std_office.id

    # 2. Compound OR routing
    or_form_id = _create_draft(
        client, spec_headers, title="OR Form", fields_schema=fields_schema
    )
    _save_and_publish(
        client,
        spec_headers,
        or_form_id,
        nodes=base_nodes,
        edges=[
            {
                "source_client_id": "s",
                "target_client_id": "spec",
                "priority": 1,
                "condition": {
                    "logic": "OR",
                    "rules": [
                        {"field": "student.academic_year", "op": "==", "value": 1},
                        {"field": "urgent", "op": "==", "value": True},
                    ],
                },
            },
            {"source_client_id": "s", "target_client_id": "std", "priority": 0, "condition": None},
            {"source_client_id": "spec", "target_client_id": "e", "priority": 0, "condition": None},
            {"source_client_id": "std", "target_client_id": "e", "priority": 0, "condition": None},
        ],
    )

    assert _submit(or_form_id, yr1_headers, 100, False) == spec_office.id
    assert _submit(or_form_id, yr2_headers, 100, True) == spec_office.id
    assert _submit(or_form_id, yr2_headers, 100, False) == std_office.id

    # 3. Validation failures for malformed compound rules & STUDENT_DEPARTMENT payloads
    bad_form_id = _create_draft(
        client, spec_headers, title="Validation Form", fields_schema=fields_schema
    )

    def _put_wf(nodes: list[dict], edges: list[dict]):
        return client.put(
            f"/api/forms/{bad_form_id}/workflow",
            headers=spec_headers,
            json={"nodes": nodes, "edges": edges},
        )

    def _compound_edges(cond: dict) -> list[dict]:
        return [
            {
                "source_client_id": "s",
                "target_client_id": "spec",
                "priority": 1,
                "condition": cond,
            },
            {"source_client_id": "s", "target_client_id": "std", "priority": 0, "condition": None},
            {"source_client_id": "spec", "target_client_id": "e", "priority": 0, "condition": None},
            {"source_client_id": "std", "target_client_id": "e", "priority": 0, "condition": None},
        ]

    # Unknown nested field -> 400
    assert (
        _put_wf(
            base_nodes,
            _compound_edges(
                {
                    "logic": "AND",
                    "rules": [
                        {"field": "urgent", "op": "==", "value": True},
                        {"field": "ghost_field", "op": "==", "value": "x"},
                    ],
                }
            ),
        ).status_code
        == 400
    )

    # File nested field -> 400
    assert (
        _put_wf(
            base_nodes,
            _compound_edges(
                {
                    "logic": "OR",
                    "rules": [
                        {"field": "amount", "op": ">", "value": 10},
                        {"field": "receipt", "op": "==", "value": "a.pdf"},
                    ],
                }
            ),
        ).status_code
        == 400
    )

    # Numeric op on text field -> 400
    assert (
        _put_wf(
            base_nodes,
            _compound_edges(
                {
                    "logic": "AND",
                    "rules": [
                        {"field": "urgent", "op": "==", "value": True},
                        {"field": "notes", "op": ">", "value": 5},
                    ],
                }
            ),
        ).status_code
        == 400
    )

    # Empty rules -> 422
    assert (
        _put_wf(base_nodes, _compound_edges({"logic": "AND", "rules": []})).status_code
        == 422
    )

    # Over 10 rules -> 422
    assert (
        _put_wf(
            base_nodes,
            _compound_edges(
                {
                    "logic": "AND",
                    "rules": [
                        {"field": "amount", "op": ">", "value": i}
                        for i in range(11)
                    ],
                }
            ),
        ).status_code
        == 422
    )

    # STUDENT_DEPARTMENT cannot have office_id set -> 422 (or 400)
    r_bad_dyn = _put_wf(
        nodes=[
            {"client_id": "s", "node_type": "START", "office_id": None, "pos_x": 0, "pos_y": 0},
            {
                "client_id": "dyn",
                "node_type": "STUDENT_DEPARTMENT",
                "office_id": dept.id,
                "pos_x": 200,
                "pos_y": 0,
            },
            {"client_id": "e", "node_type": "END", "office_id": None, "pos_x": 400, "pos_y": 0},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "dyn", "priority": 0, "condition": None},
            {"source_client_id": "dyn", "target_client_id": "e", "priority": 0, "condition": None},
        ],
    )
    assert r_bad_dyn.status_code in (400, 422)

    # STUDENT_DEPARTMENT missing unconditional fallback edge -> 400
    r_no_fallback = _put_wf(
        nodes=[
            {"client_id": "s", "node_type": "START", "office_id": None, "pos_x": 0, "pos_y": 0},
            {
                "client_id": "dyn",
                "node_type": "STUDENT_DEPARTMENT",
                "office_id": None,
                "pos_x": 200,
                "pos_y": 0,
            },
            {"client_id": "e", "node_type": "END", "office_id": None, "pos_x": 400, "pos_y": 0},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "dyn", "priority": 0, "condition": None},
            {
                "source_client_id": "dyn",
                "target_client_id": "e",
                "priority": 1,
                "condition": {"field": "urgent", "op": "==", "value": True},
            },
        ],
    )
    assert r_no_fallback.status_code == 400
