import json
from datetime import timedelta
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Application, ApplicationHistory, Office, utcnow

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"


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


def _create_branching_form(
    client: TestClient,
    headers: dict[str, str],
    *,
    title: str,
    office_id: int,
) -> int:
    return _publish_form(
        client,
        headers,
        title=title,
        fields_schema=[
            {"id": "reason", "label": "Reason", "type": "text", "required": True},
            {"id": "auto_ok", "label": "Auto Approve", "type": "checkbox", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o1", "node_type": "OFFICE", "office_id": office_id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {
                "source_client_id": "s",
                "target_client_id": "e",
                "priority": 0,
                "condition": {"field": "auto_ok", "op": "==", "value": True},
            },
            {"source_client_id": "s", "target_client_id": "o1"},
            {"source_client_id": "o1", "target_client_id": "e"},
        ],
    )


def test_list_student_applications_isolation_ordering_and_statuses(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    second_office_bundle,
    student_factory,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    student_a, headers_stu_a = student_factory(department_id=dept_a.id, academic_year=2)
    _, headers_stu_b = student_factory(department_id=dept_a.id, academic_year=2)

    form_id = _create_branching_form(
        client, headers_a, title="Leave Request", office_id=dept_b.id
    )

    r1 = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=headers_stu_a,
        data={"answers_json": json.dumps({"reason": "First", "auto_ok": False})},
    )
    assert r1.status_code == 201
    app1_id = r1.json()["id"]

    r2 = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=headers_stu_a,
        data={"answers_json": json.dumps({"reason": "Second", "auto_ok": True})},
    )
    assert r2.status_code == 201
    app2_id = r2.json()["id"]

    # Student B submits an application that must never appear in Student A's list
    r_b = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=headers_stu_b,
        data={"answers_json": json.dumps({"reason": "Other student", "auto_ok": False})},
    )
    assert r_b.status_code == 201
    app_b_id = r_b.json()["id"]

    resp = client.get("/api/student/applications", headers=headers_stu_a)
    assert resp.status_code == 200
    items = resp.json()

    assert [item["id"] for item in items] == [app2_id, app1_id]
    assert app_b_id not in {item["id"] for item in items}

    approved_item, in_progress_item = items
    assert approved_item["form_title"] == "Leave Request"
    assert approved_item["student_id"] == student_a.id
    assert approved_item["student_roll_number"] == student_a.roll_number
    assert approved_item["student_name"] == student_a.full_name
    assert approved_item["status"] == "APPROVED"
    assert approved_item["current_node_id"] is None
    assert approved_item["current_office_id"] is None
    assert approved_item["current_office_name"] is None
    assert approved_item["completed_at"] is not None

    assert in_progress_item["status"] == "IN_PROGRESS"
    assert in_progress_item["current_node_id"] is not None
    assert in_progress_item["current_office_id"] == dept_b.id
    assert in_progress_item["current_office_name"] == dept_b.name
    assert in_progress_item["completed_at"] is None

    # Verify tie-breaking order id DESC when submitted_at timestamps match
    same_ts = utcnow()
    db_session.get(Application, app1_id).submitted_at = same_ts
    db_session.get(Application, app2_id).submitted_at = same_ts
    db_session.commit()

    resp_tie = client.get("/api/student/applications", headers=headers_stu_a)
    assert resp_tie.status_code == 200
    assert [item["id"] for item in resp_tie.json()] == [app2_id, app1_id]


def test_list_student_applications_filtering_pagination_and_validation(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    _, student_headers = student_bundle

    form1_id = _create_branching_form(
        client, headers_a, title="Form One", office_id=dept_b.id
    )
    form2_id = _create_branching_form(
        client, headers_a, title="Form Two", office_id=dept_a.id
    )

    a1 = client.post(
        f"/api/student/forms/{form1_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"reason": "F1 IN_PROGRESS", "auto_ok": False})},
    ).json()["id"]
    a2 = client.post(
        f"/api/student/forms/{form1_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"reason": "F1 APPROVED", "auto_ok": True})},
    ).json()["id"]
    a3 = client.post(
        f"/api/student/forms/{form2_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"reason": "F2 IN_PROGRESS", "auto_ok": False})},
    ).json()["id"]

    # Filter by status
    r_approved = client.get(
        "/api/student/applications?status=APPROVED", headers=student_headers
    )
    assert r_approved.status_code == 200
    assert [x["id"] for x in r_approved.json()] == [a2]

    r_in_prog = client.get(
        "/api/student/applications?status=IN_PROGRESS", headers=student_headers
    )
    assert r_in_prog.status_code == 200
    assert [x["id"] for x in r_in_prog.json()] == [a3, a1]

    # Filter by form_id
    r_form1 = client.get(
        f"/api/student/applications?form_id={form1_id}", headers=student_headers
    )
    assert r_form1.status_code == 200
    assert [x["id"] for x in r_form1.json()] == [a2, a1]

    # Pagination limit=1 & offset=1 (newest-first order is [a3, a2, a1])
    r_page = client.get(
        "/api/student/applications?limit=1&offset=1", headers=student_headers
    )
    assert r_page.status_code == 200
    assert [x["id"] for x in r_page.json()] == [a2]

    # Invalid query params -> 422
    for bad_query in (
        "status=BOGUS",
        "limit=0",
        "limit=101",
        "offset=-1",
        "form_id=0",
    ):
        r_bad = client.get(
            f"/api/student/applications?{bad_query}", headers=student_headers
        )
        assert r_bad.status_code == 422, f"Expected 422 for {bad_query}"


def test_list_student_applications_zero_n_plus_1(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    _, student_headers = student_bundle

    form_id = _create_branching_form(
        client, headers_a, title="N+1 Check Form", office_id=dept_b.id
    )

    for idx in range(4):
        r = client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=student_headers,
            data={
                "answers_json": json.dumps(
                    {"reason": f"App {idx}", "auto_ok": idx % 2 == 0}
                )
            },
        )
        assert r.status_code == 201

    db_session.expire_all()
    conn = db_session.connection()
    executed_sql: list[str] = []

    def _before_cursor_execute(
        conn, cursor, statement, parameters, context, executemany
    ):
        executed_sql.append(statement)

    event.listen(conn, "before_cursor_execute", _before_cursor_execute)
    try:
        resp = client.get("/api/student/applications", headers=student_headers)
    finally:
        event.remove(conn, "before_cursor_execute", _before_cursor_execute)

    assert resp.status_code == 200
    assert len(resp.json()) == 4
    assert 1 <= len(executed_sql) <= 3


def test_get_student_application_detail_schema_docs_and_history_order(
    client: TestClient,
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    dept_a, office_user_a, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    student, student_headers = student_bundle

    fields = [
        {"id": "reason", "label": "Reason", "type": "text", "required": True},
        {"id": "amount", "label": "Amount", "type": "number", "required": True},
        {
            "id": "hostel",
            "label": "Hostel",
            "type": "select",
            "required": True,
            "options": ["Amber", "Garnet"],
        },
        {"id": "receipt", "label": "Receipt", "type": "file", "required": True},
    ]
    form_id = _publish_form(
        client,
        headers_a,
        title="Detail Inspection Form",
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
    )

    r_sub = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={
            "answers_json": json.dumps(
                {"reason": "Lab supplies", "amount": 420, "hostel": "Garnet"}
            ),
            "file_field_ids": ["receipt"],
        },
        files=[("files", ("invoice.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]

    # Add a later history entry to verify chronological (timestamp, id) ordering
    app_row = db_session.get(Application, app_id)
    later_ts = app_row.submitted_at + timedelta(seconds=30)
    db_session.add(
        ApplicationHistory(
            application_id=app_id,
            actor_user_id=office_user_a.id,
            stage_office_id=dept_a.id,
            action="APPROVED",
            comment="Looks good",
            timestamp=later_ts,
        )
    )
    db_session.commit()

    resp = client.get(f"/api/student/applications/{app_id}", headers=student_headers)
    assert resp.status_code == 200
    detail = resp.json()

    assert detail["id"] == app_id
    assert detail["fields_schema"] == [
        {"id": "reason", "label": "Reason", "type": "text", "required": True, "options": None},
        {"id": "amount", "label": "Amount", "type": "number", "required": True, "options": None},
        {
            "id": "hostel",
            "label": "Hostel",
            "type": "select",
            "required": True,
            "options": ["Amber", "Garnet"],
        },
        {"id": "receipt", "label": "Receipt", "type": "file", "required": True, "options": None},
    ]
    assert detail["answers"] == {
        "reason": "Lab supplies",
        "amount": 420,
        "hostel": "Garnet",
    }

    assert len(detail["documents"]) == 1
    doc = detail["documents"][0]
    assert set(doc.keys()) == {
        "id",
        "field_id",
        "original_filename",
        "mime_type",
        "file_size",
        "uploaded_at",
    }
    assert doc["field_id"] == "receipt"
    assert doc["original_filename"] == "invoice.pdf"
    assert doc["mime_type"] == "application/pdf"
    assert doc["file_size"] == len(PDF_BYTES)
    assert "stored_uuid_name" not in doc
    assert "encrypted_dek" not in doc
    assert "file_nonce" not in doc

    assert len(detail["history"]) == 2
    assert [h["action"] for h in detail["history"]] == ["SUBMITTED", "APPROVED"]
    assert detail["history"][0]["actor_name"] == student.full_name
    assert detail["history"][0]["stage_office_name"] is None
    assert detail["history"][1]["actor_name"] == office_user_a.full_name
    assert detail["history"][1]["stage_office_id"] == dept_a.id
    assert detail["history"][1]["stage_office_name"] == dept_a.name
    assert detail["history"][1]["comment"] == "Looks good"


def test_post_deactivation_visibility_for_existing_applications(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    student_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    _, student_headers = student_bundle

    form_id = _create_branching_form(
        client, headers_a, title="Pre-Deactivation Form", office_id=dept_a.id
    )
    r_sub = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"reason": "Existing", "auto_ok": False})},
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]

    # Deactivate the issuing office directly; existing application remains visible
    db_session.get(Office, dept_a.id).is_active = False
    db_session.commit()

    r_list = client.get("/api/student/applications", headers=student_headers)
    assert r_list.status_code == 200
    assert any(item["id"] == app_id for item in r_list.json())

    r_detail = client.get(
        f"/api/student/applications/{app_id}", headers=student_headers
    )
    assert r_detail.status_code == 200
    assert r_detail.json()["id"] == app_id


def test_student_tracking_security_idor_and_rbac(
    client: TestClient,
    dept_office_bundle,
    admin_headers: dict[str, str],
    student_factory,
):
    dept_a, _, headers_a = dept_office_bundle
    _, headers_stu_a = student_factory(department_id=dept_a.id, academic_year=2)
    _, headers_stu_b = student_factory(department_id=dept_a.id, academic_year=2)

    form_id = _create_branching_form(
        client, headers_a, title="Protected App Form", office_id=dept_a.id
    )
    app_id = client.post(
        f"/api/student/forms/{form_id}/submit",
        headers=headers_stu_a,
        data={"answers_json": json.dumps({"reason": "Private", "auto_ok": False})},
    ).json()["id"]

    # Student B cannot read Student A's application -> 403
    assert (
        client.get(
            f"/api/student/applications/{app_id}", headers=headers_stu_b
        ).status_code
        == 403
    )

    # Nonexistent ID -> 404
    assert (
        client.get(
            "/api/student/applications/9999999", headers=headers_stu_a
        ).status_code
        == 404
    )

    # OFFICE and ADMIN roles blocked from student tracking endpoints -> 403
    for role_headers in (headers_a, admin_headers):
        assert (
            client.get("/api/student/applications", headers=role_headers).status_code
            == 403
        )
        assert (
            client.get(
                f"/api/student/applications/{app_id}", headers=role_headers
            ).status_code
            == 403
        )
