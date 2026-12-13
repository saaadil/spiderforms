import json
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.auth import hash_password
from app.config import settings
from app.models import Application, ApplicationHistory, User, utcnow
from tests.conftest import auth_headers_for

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"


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


def _create_two_branch_form(
    client: TestClient,
    issuer_headers: dict[str, str],
    *,
    title: str,
    stage_office_id: int,
) -> dict:
    return _publish_form(
        client,
        issuer_headers,
        title=title,
        fields_schema=[
            {"id": "note", "label": "Note", "type": "text", "required": True},
            {"id": "auto_ok", "label": "Auto Approve", "type": "checkbox", "required": True},
        ],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "stage1", "node_type": "OFFICE", "office_id": stage_office_id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {
                "source_client_id": "s",
                "target_client_id": "e",
                "priority": 0,
                "condition": {"field": "auto_ok", "op": "==", "value": True},
            },
            {"source_client_id": "s", "target_client_id": "stage1"},
            {"source_client_id": "stage1", "target_client_id": "e"},
        ],
    )


def test_office_inbox_fifo_filtering_pagination_and_exclusions(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    office_a, _, headers_a = dept_office_bundle
    office_b, _, headers_b = second_office_bundle
    _, student_headers = student_bundle

    form1 = _create_two_branch_form(
        client, headers_b, title="Inbox Form 1", stage_office_id=office_a.id
    )
    form2 = _create_two_branch_form(
        client, headers_b, title="Inbox Form 2", stage_office_id=office_a.id
    )
    form_other = _create_two_branch_form(
        client, headers_a, title="Other Office Inbox Form", stage_office_id=office_b.id
    )

    def _submit(form_id: int, note: str, *, auto_ok: bool = False) -> int:
        resp = client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": note, "auto_ok": auto_ok})},
        )
        assert resp.status_code == 201, resp.text
        return resp.json()["id"]

    app1_id = _submit(form1["id"], "First FIFO")
    app2_id = _submit(form2["id"], "Second FIFO")
    app3_id = _submit(form1["id"], "Third FIFO")
    app_approved_id = _submit(form1["id"], "Auto Approved", auto_ok=True)
    app_rejected_id = _submit(form1["id"], "Will Reject")
    app_correction_id = _submit(form1["id"], "Needs Correction")
    app_other_id = _submit(form_other["id"], "At Office B")

    # Mark rejected (terminal) and correction_required (still pointing to office_a node!)
    rejected_row = db_session.get(Application, app_rejected_id)
    rejected_row.status = "REJECTED"
    rejected_row.current_node_id = None
    rejected_row.current_office_id = None
    rejected_row.completed_at = utcnow()

    correction_row = db_session.get(Application, app_correction_id)
    assert correction_row.current_node_id is not None
    correction_row.status = "CORRECTION_REQUIRED"
    db_session.commit()

    # Default FIFO list (submitted_at ASC, id ASC)
    r_inbox = client.get("/api/office/inbox", headers=headers_a)
    assert r_inbox.status_code == 200
    inbox_ids = [item["id"] for item in r_inbox.json()]
    assert inbox_ids == [app1_id, app2_id, app3_id]
    assert app_approved_id not in inbox_ids
    assert app_rejected_id not in inbox_ids
    assert app_correction_id not in inbox_ids
    assert app_other_id not in inbox_ids

    # Form filter & pagination
    r_f2 = client.get(f"/api/office/inbox?form_id={form2['id']}", headers=headers_a)
    assert r_f2.status_code == 200
    assert [x["id"] for x in r_f2.json()] == [app2_id]

    r_page = client.get("/api/office/inbox?limit=1&offset=1", headers=headers_a)
    assert r_page.status_code == 200
    assert [x["id"] for x in r_page.json()] == [app2_id]

    # Tie-break ordering: identical submitted_at orders by id ASC
    same_ts = utcnow()
    db_session.get(Application, app1_id).submitted_at = same_ts
    db_session.get(Application, app3_id).submitted_at = same_ts
    db_session.commit()

    r_tie = client.get(f"/api/office/inbox?form_id={form1['id']}", headers=headers_a)
    assert r_tie.status_code == 200
    assert [x["id"] for x in r_tie.json()] == [app1_id, app3_id]

    # Query param validation -> 422
    for bad in ("form_id=0", "limit=0", "limit=101", "offset=-1"):
        assert client.get(f"/api/office/inbox?{bad}", headers=headers_a).status_code == 422


def test_office_applications_all_visibility_rules_no_duplicates_and_filtering(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    second_office_bundle,
    admin_office_bundle,
    student_bundle,
):
    office_a, user_a, headers_a = dept_office_bundle
    office_b, _, headers_b = second_office_bundle
    office_c, _, _ = admin_office_bundle
    _, student_headers = student_bundle

    # Form 1: issued by office_a, stage1 at office_a (matches issuer + current + multiple history)
    form_all_three = _create_two_branch_form(
        client, headers_a, title="All Three Rules", stage_office_id=office_a.id
    )
    # Form 2: issued by office_a, sitting at office_b (issuer only)
    form_issuer_only = _create_two_branch_form(
        client, headers_a, title="Issuer Only", stage_office_id=office_b.id
    )
    # Form 3: issued by office_b, sitting at office_a (current stage only)
    form_current_only = _create_two_branch_form(
        client, headers_b, title="Current Stage Only", stage_office_id=office_a.id
    )
    # Form 4: issued by office_b, DAG office_a -> office_c (will advance to office_c for past actor)
    form_past_stage = _publish_form(
        client,
        headers_b,
        title="Past Stage Only",
        fields_schema=[{"id": "note", "label": "Note", "type": "text", "required": True}],
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "st1", "node_type": "OFFICE", "office_id": office_a.id},
            {"client_id": "st2", "node_type": "OFFICE", "office_id": office_c.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "st1"},
            {"source_client_id": "st1", "target_client_id": "st2"},
            {"source_client_id": "st2", "target_client_id": "e"},
        ],
    )
    # Form 5: completely unrelated to office_a (issued by office_b, stage at office_c)
    form_unrelated = _create_two_branch_form(
        client, headers_b, title="Unrelated", stage_office_id=office_c.id
    )

    def _submit(form_id: int, note: str, *, auto_ok: bool | None = False) -> int:
        payload = {"note": note}
        if auto_ok is not None:
            payload["auto_ok"] = auto_ok
        resp = client.post(
            f"/api/student/forms/{form_id}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps(payload)},
        )
        assert resp.status_code == 201, resp.text
        return resp.json()["id"]

    app_all_three_id = _submit(form_all_three["id"], "Matches all 3", auto_ok=False)
    app_issuer_only_id = _submit(form_issuer_only["id"], "Issuer only", auto_ok=True)
    app_current_only_id = _submit(form_current_only["id"], "Current only", auto_ok=False)
    app_past_stage_id = _submit(form_past_stage["id"], "Past stage", auto_ok=None)
    app_unrelated_id = _submit(form_unrelated["id"], "Unrelated", auto_ok=False)

    # Add multiple history entries for office_a on app_all_three to verify zero duplicates
    db_session.add_all(
        [
            ApplicationHistory(
                application_id=app_all_three_id,
                actor_user_id=user_a.id,
                stage_office_id=office_a.id,
                action="CORRECTION_REQUESTED",
                comment="Check 1",
            ),
            ApplicationHistory(
                application_id=app_all_three_id,
                actor_user_id=user_a.id,
                stage_office_id=office_a.id,
                action="APPROVED",
                comment="Check 2",
            ),
        ]
    )

    # Advance app_past_stage from office_a to office_c and log office_a approval in history
    office_c_node_id = next(
        n["id"]
        for n in form_past_stage["nodes"]
        if n["office_id"] == office_c.id
    )
    past_row = db_session.get(Application, app_past_stage_id)
    past_row.current_node_id = office_c_node_id
    past_row.current_office_id = office_c.id
    db_session.add(
        ApplicationHistory(
            application_id=app_past_stage_id,
            actor_user_id=user_a.id,
            stage_office_id=office_a.id,
            action="APPROVED",
            comment="Forwarded to C",
        )
    )
    db_session.commit()

    # List all visible to office_a newest-first (zero duplicates)
    r_all = client.get("/api/office/applications", headers=headers_a)
    assert r_all.status_code == 200
    all_ids = [item["id"] for item in r_all.json()]
    assert all_ids == [
        app_past_stage_id,
        app_current_only_id,
        app_issuer_only_id,
        app_all_three_id,
    ]
    assert len(all_ids) == len(set(all_ids)) == 4
    assert app_unrelated_id not in all_ids

    # Status filter, form_id filter, and pagination
    r_approved = client.get(
        "/api/office/applications?status=APPROVED", headers=headers_a
    )
    assert r_approved.status_code == 200
    assert [x["id"] for x in r_approved.json()] == [app_issuer_only_id]

    r_form = client.get(
        f"/api/office/applications?form_id={form_current_only['id']}", headers=headers_a
    )
    assert r_form.status_code == 200
    assert [x["id"] for x in r_form.json()] == [app_current_only_id]

    r_page = client.get(
        "/api/office/applications?limit=1&offset=1", headers=headers_a
    )
    assert r_page.status_code == 200
    assert [x["id"] for x in r_page.json()] == [app_current_only_id]

    # Tie-break ordering: identical submitted_at orders by id DESC
    same_ts = utcnow()
    db_session.get(Application, app_all_three_id).submitted_at = same_ts
    db_session.get(Application, app_past_stage_id).submitted_at = same_ts
    db_session.commit()

    r_tie = client.get("/api/office/applications", headers=headers_a)
    assert r_tie.status_code == 200
    tie_ids = [item["id"] for item in r_tie.json()]
    assert tie_ids.index(app_past_stage_id) < tie_ids.index(app_all_three_id)

    # Validation errors -> 422
    for bad in ("status=BOGUS", "form_id=0", "limit=0", "limit=101", "offset=-1"):
        assert (
            client.get(f"/api/office/applications?{bad}", headers=headers_a).status_code
            == 422
        )


def test_office_inbox_and_applications_zero_n_plus_1(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    office_a, user_a, headers_a = dept_office_bundle
    _, _, headers_b = second_office_bundle
    _, student_headers = student_bundle

    form = _create_two_branch_form(
        client, headers_b, title="Zero N+1 Office Form", stage_office_id=office_a.id
    )

    for idx in range(4):
        resp = client.post(
            f"/api/student/forms/{form['id']}/submit",
            headers=student_headers,
            data={"answers_json": json.dumps({"note": f"App {idx}", "auto_ok": False})},
        )
        assert resp.status_code == 201
        db_session.add(
            ApplicationHistory(
                application_id=resp.json()["id"],
                actor_user_id=user_a.id,
                stage_office_id=office_a.id,
                action="CORRECTION_REQUESTED",
                comment=f"Note {idx}",
            )
        )
    db_session.commit()

    def _measure_queries(path: str) -> tuple[int, list[str]]:
        db_session.expire_all()
        conn = db_session.connection()
        executed_sql: list[str] = []

        def _before_cursor_execute(
            conn, cursor, statement, parameters, context, executemany
        ):
            executed_sql.append(statement)

        event.listen(conn, "before_cursor_execute", _before_cursor_execute)
        try:
            resp = client.get(path, headers=headers_a)
        finally:
            event.remove(conn, "before_cursor_execute", _before_cursor_execute)

        assert resp.status_code == 200
        return len(resp.json()), executed_sql

    inbox_count, inbox_sql = _measure_queries("/api/office/inbox")
    assert inbox_count == 4
    assert 1 <= len(inbox_sql) <= 3

    apps_count, apps_sql = _measure_queries("/api/office/applications")
    assert apps_count == 4
    assert 1 <= len(apps_sql) <= 3


def test_get_office_application_detail_across_all_three_visibility_paths(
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

    office_a, user_a, headers_a = dept_office_bundle
    office_b, user_b, headers_b = second_office_bundle
    office_c, _, headers_c = admin_office_bundle
    _, student_headers = student_bundle

    # Issued by office_a, DAG: office_b -> office_c -> END
    form = _publish_form(
        client,
        headers_a,
        title="Multi-Stage Detail Form",
        fields_schema=[
            {"id": "reason", "label": "Reason", "type": "text", "required": True},
            {"id": "amount", "label": "Amount", "type": "number", "required": True},
            {"id": "receipt", "label": "Receipt", "type": "file", "required": True},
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
            "answers_json": json.dumps({"reason": "Travel claim", "amount": 950}),
            "file_field_ids": ["receipt"],
        },
        files=[("files", ("receipt.pdf", PDF_BYTES, "application/pdf"))],
    )
    assert r_sub.status_code == 201
    app_id = r_sub.json()["id"]

    # Path 1: Issuer (office_a) and Path 2: Current stage (office_b)
    for headers in (headers_a, headers_b):
        r_det = client.get(f"/api/office/applications/{app_id}", headers=headers)
        assert r_det.status_code == 200
        d = r_det.json()
        assert d["id"] == app_id
        assert len(d["fields_schema"]) == 3
        assert d["answers"] == {"reason": "Travel claim", "amount": 950}
        assert len(d["documents"]) == 1
        doc = d["documents"][0]
        assert doc["original_filename"] == "receipt.pdf"
        assert "stored_uuid_name" not in doc
        assert "encrypted_dek" not in doc
        assert "file_nonce" not in doc
        assert [h["action"] for h in d["history"]] == ["SUBMITTED"]

    # Advance app from office_b to office_c and log office_b history -> Path 3: Past stage actor
    office_c_node_id = next(
        n["id"] for n in form["nodes"] if n["office_id"] == office_c.id
    )
    app_row = db_session.get(Application, app_id)
    app_row.current_node_id = office_c_node_id
    app_row.current_office_id = office_c.id
    db_session.add(
        ApplicationHistory(
            application_id=app_id,
            actor_user_id=user_b.id,
            stage_office_id=office_b.id,
            action="APPROVED",
            comment="Passed stage 1",
        )
    )
    db_session.commit()

    # Path 3: office_b is no longer current stage and is not issuer, but is in history -> 200
    r_past = client.get(f"/api/office/applications/{app_id}", headers=headers_b)
    assert r_past.status_code == 200
    assert [h["action"] for h in r_past.json()["history"]] == ["SUBMITTED", "APPROVED"]

    # Current stage office_c also now has 200
    assert (
        client.get(f"/api/office/applications/{app_id}", headers=headers_c).status_code
        == 200
    )


def test_office_cross_office_idor_unlinked_and_rbac(
    client: TestClient,
    db_session: Session,
    dept_office_bundle,
    second_office_bundle,
    admin_office_bundle,
    office_factory,
    admin_headers: dict[str, str],
    student_bundle,
):
    office_a, _, headers_a = dept_office_bundle
    office_downstream, _, headers_downstream = second_office_bundle
    _, _, headers_unrelated = admin_office_bundle
    _, student_headers = student_bundle

    # Form issued by office_a, DAG: office_a -> office_downstream -> END
    form = _publish_form(
        client,
        headers_a,
        title="Downstream Guard Form",
        fields_schema=[{"id": "note", "label": "Note", "type": "text", "required": True}],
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
    app_id = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=student_headers,
        data={"answers_json": json.dumps({"note": "At stage 1"})},
    ).json()["id"]

    # Both unrelated office AND downstream office (before app reaches them) are blocked
    for blocked_headers in (headers_unrelated, headers_downstream):
        assert (
            client.get(
                f"/api/office/applications/{app_id}", headers=blocked_headers
            ).status_code
            == 403
        )
        inbox_ids = {
            x["id"]
            for x in client.get("/api/office/inbox", headers=blocked_headers).json()
        }
        app_ids = {
            x["id"]
            for x in client.get(
                "/api/office/applications", headers=blocked_headers
            ).json()
        }
        assert app_id not in inbox_ids
        assert app_id not in app_ids

    # Nonexistent application -> 404 for valid linked office
    assert (
        client.get("/api/office/applications/9999999", headers=headers_a).status_code
        == 404
    )

    # OFFICE user with office_id=None gets 403 on all 3 endpoints (even nonexistent ID)
    unlinked_office_user = User(
        email=f"unlinked_{uuid4().hex[:8]}@test.local",
        full_name="Unlinked Office User",
        password_hash=hash_password("officepass123"),
        role="OFFICE",
        office_id=None,
        is_active=True,
    )
    db_session.add(unlinked_office_user)
    db_session.commit()
    db_session.refresh(unlinked_office_user)
    unlinked_headers = auth_headers_for(unlinked_office_user)

    for path in (
        "/api/office/inbox",
        "/api/office/applications",
        f"/api/office/applications/{app_id}",
        "/api/office/applications/9999999",
    ):
        resp = client.get(path, headers=unlinked_headers)
        assert resp.status_code == 403
        assert resp.json()["detail"] == "User is not linked to an office"

    # STUDENT and ADMIN blocked on all 3 endpoints -> 403
    for role_headers in (student_headers, admin_headers):
        for path in (
            "/api/office/inbox",
            "/api/office/applications",
            f"/api/office/applications/{app_id}",
        ):
            assert client.get(path, headers=role_headers).status_code == 403
