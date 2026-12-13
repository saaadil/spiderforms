import json
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy import delete, text
from sqlalchemy.orm import Session

from app.models import (
    Application,
    ApplicationHistory,
    Document,
    Form,
    Office,
    User,
    WorkflowEdge,
    WorkflowNode,
)


def _clear_domain_rows_in_tx(db_session: Session, keep_admin_id: int) -> None:
    """Clear existing rows inside the rolled-back test transaction for deterministic assertions."""
    db_session.execute(delete(ApplicationHistory))
    db_session.execute(delete(Document))
    db_session.execute(delete(Application))
    db_session.execute(delete(WorkflowEdge))
    db_session.execute(delete(WorkflowNode))
    db_session.execute(delete(Form))
    db_session.execute(delete(User).where(User.id != keep_admin_id))
    db_session.execute(delete(Office))
    db_session.flush()


def _publish_form(
    client: TestClient,
    headers: dict[str, str],
    *,
    title: str,
    nodes: list[dict],
    edges: list[dict],
) -> dict:
    r_create = client.post(
        "/api/forms",
        headers=headers,
        json={
            "title": title,
            "fields_schema": [
                {"id": "reason", "label": "Reason", "type": "text", "required": True}
            ],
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
    return r_pub.json()


def test_admin_stats_empty_defaults_cache_and_days_validation(
    client: TestClient,
    db_session: Session,
    admin_user: User,
    admin_headers: dict[str, str],
) -> None:
    _clear_domain_rows_in_tx(db_session, admin_user.id)

    today_utc = datetime.now(timezone.utc).date()

    r_default = client.get("/api/admin/stats", headers=admin_headers)
    assert r_default.status_code == 200
    assert r_default.headers.get("cache-control") == "no-store"

    data = r_default.json()
    assert data["total_offices"] == 0
    assert data["active_offices"] == 0
    assert data["total_students"] == 0
    assert data["total_forms"] == 0
    assert data["published_forms"] == 0
    assert data["total_applications"] == 0
    assert data["completed_applications"] == 0
    assert data["avg_processing_time_hours"] is None
    assert data["completed_by_form"] == []
    assert data["office_stats"] == []
    assert len(data["trends"]) == 30
    assert data["trends"][0]["date"] == (today_utc - timedelta(days=29)).isoformat()
    assert data["trends"][-1]["date"] == today_utc.isoformat()
    assert all(pt["submitted"] == 0 and pt["completed"] == 0 for pt in data["trends"])

    # Custom valid day windows
    for window in (7, 90, 365):
        r_win = client.get(f"/api/admin/stats?days={window}", headers=admin_headers)
        assert r_win.status_code == 200
        trends = r_win.json()["trends"]
        assert len(trends) == window
        assert trends[0]["date"] == (today_utc - timedelta(days=window - 1)).isoformat()
        assert trends[-1]["date"] == today_utc.isoformat()

    # Invalid day bounds -> 422
    for invalid_days in (0, 1, 6, 366, 400):
        assert (
            client.get(
                f"/api/admin/stats?days={invalid_days}", headers=admin_headers
            ).status_code
            == 422
        )


def test_admin_stats_level2_analytics_multi_office_and_anti_fanout(
    client: TestClient,
    db_session: Session,
    admin_user: User,
    admin_headers: dict[str, str],
    office_factory,
    student_factory,
) -> None:
    _clear_domain_rows_in_tx(db_session, admin_user.id)

    office_alpha, _, headers_alpha = office_factory(
        name="Alpha Engineering", office_type="DEPARTMENT", is_active=True
    )
    office_beta, _, headers_beta = office_factory(
        name="Beta Registrar", office_type="ADMIN_OFFICE", is_active=True
    )
    office_gamma, _, _ = office_factory(
        name="Gamma Inactive", office_type="ADMIN_OFFICE", is_active=False
    )

    _, s1_headers = student_factory(department_id=office_alpha.id, academic_year=2)
    _, s2_headers = student_factory(department_id=office_alpha.id, academic_year=3)

    # Form A issued by Alpha: START -> Alpha -> Beta -> END
    form_a = _publish_form(
        client,
        headers_alpha,
        title="Alpha Clearance",
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "a", "node_type": "OFFICE", "office_id": office_alpha.id},
            {"client_id": "b", "node_type": "OFFICE", "office_id": office_beta.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "a"},
            {"source_client_id": "a", "target_client_id": "b"},
            {"source_client_id": "b", "target_client_id": "e"},
        ],
    )

    # Form B issued by Beta: START -> Beta -> END
    form_b = _publish_form(
        client,
        headers_beta,
        title="Beta Transcript",
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "b", "node_type": "OFFICE", "office_id": office_beta.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "b"},
            {"source_client_id": "b", "target_client_id": "e"},
        ],
    )

    def _submit(stu_headers: dict[str, str], fid: int) -> int:
        r = client.post(
            f"/api/student/forms/{fid}/submit",
            headers=stu_headers,
            data={"answers_json": json.dumps({"reason": "Test request"})},
        )
        assert r.status_code == 201, r.text
        return r.json()["id"]

    # app_1 (Form A): SUBMIT -> Alpha CORRECTION_REQUESTED -> RESUBMIT -> Alpha APPROVED -> Beta APPROVED (END)
    app_1 = _submit(s1_headers, form_a["id"])
    assert (
        client.post(
            f"/api/office/applications/{app_1}/action",
            headers=headers_alpha,
            json={"action": "REQUEST_CORRECTION", "comment": "Fix signature"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/student/applications/{app_1}/resubmit",
            headers=s1_headers,
            data={"answers_json": json.dumps({"reason": "Updated reason"})},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/office/applications/{app_1}/action",
            headers=headers_alpha,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/office/applications/{app_1}/action",
            headers=headers_beta,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )

    # app_2 (Form A): SUBMIT -> Alpha REJECTED
    app_2 = _submit(s2_headers, form_a["id"])
    assert (
        client.post(
            f"/api/office/applications/{app_2}/action",
            headers=headers_alpha,
            json={"action": "REJECT", "comment": "Invalid request"},
        ).status_code
        == 200
    )

    # app_3 (Form A): SUBMIT -> Alpha APPROVED -> IN_PROGRESS waiting at Beta
    app_3 = _submit(s1_headers, form_a["id"])
    assert (
        client.post(
            f"/api/office/applications/{app_3}/action",
            headers=headers_alpha,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )

    # app_4 (Form B): SUBMIT -> Beta APPROVED (sub-minute 30s approval)
    app_4 = _submit(s2_headers, form_b["id"])
    assert (
        client.post(
            f"/api/office/applications/{app_4}/action",
            headers=headers_beta,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )

    # app_5 (Form B): SUBMIT -> Beta APPROVED (backdated 40 days ago, outside 30d window, inside 90d window)
    app_5 = _submit(s1_headers, form_b["id"])
    assert (
        client.post(
            f"/api/office/applications/{app_5}/action",
            headers=headers_beta,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )

    today_utc = datetime.now(timezone.utc).date()
    today_midnight = datetime(
        today_utc.year, today_utc.month, today_utc.day, tzinfo=timezone.utc
    )

    # Use 23:30 UTC on earlier days alongside non-UTC Postgres session TimeZone to prove UTC bucket accuracy
    timestamps = {
        app_1: (
            today_midnight - timedelta(days=2) + timedelta(hours=23, minutes=30),
            today_midnight - timedelta(days=1) + timedelta(hours=23, minutes=30),
        ),  # 24.0h exact
        app_2: (
            today_midnight - timedelta(days=1) + timedelta(hours=10),
            today_midnight - timedelta(days=1) + timedelta(hours=16),
        ),  # 6.0h exact
        app_3: (
            today_midnight - timedelta(days=1) + timedelta(hours=11),
            None,
        ),  # IN_PROGRESS
        app_4: (
            today_midnight + timedelta(hours=0, minutes=1),
            today_midnight + timedelta(hours=0, minutes=1, seconds=30),
        ),  # 30s = 0.008333...h
        app_5: (
            today_midnight - timedelta(days=42) + timedelta(hours=8),
            today_midnight - timedelta(days=40) + timedelta(hours=8),
        ),  # 48.0h exact
    }
    for app_id, (sub_ts, comp_ts) in timestamps.items():
        row = db_session.get(Application, app_id)
        assert row is not None
        row.submitted_at = sub_ts
        row.completed_at = comp_ts
    db_session.flush()

    # Force a non-UTC PostgreSQL session TimeZone inside this transaction
    db_session.execute(text("SET LOCAL TIME ZONE 'Asia/Kolkata'"))

    r_30 = client.get("/api/admin/stats?days=30", headers=admin_headers)
    assert r_30.status_code == 200
    stats_30 = r_30.json()

    assert stats_30["total_offices"] == 3
    assert stats_30["active_offices"] == 2
    assert stats_30["total_students"] == 2
    assert stats_30["total_forms"] == 2
    assert stats_30["published_forms"] == 2
    assert stats_30["total_applications"] == 5
    assert stats_30["completed_applications"] == 4
    assert stats_30["applications_by_status"] == {
        "IN_PROGRESS": 1,
        "CORRECTION_REQUIRED": 0,
        "APPROVED": 3,
        "REJECTED": 1,
    }

    # (24.0 + 6.0 + 30/3600 + 48.0) / 4 = 19.50208333... -> 19.5021
    assert stats_30["avg_processing_time_hours"] == 19.5021

    # Tie on completed_count=2 sorted alphabetically by form_title
    assert stats_30["completed_by_form"] == [
        {
            "form_id": form_a["id"],
            "form_title": "Alpha Clearance",
            "completed_count": 2,
            "approved_count": 1,
            "rejected_count": 1,
        },
        {
            "form_id": form_b["id"],
            "form_title": "Beta Transcript",
            "completed_count": 2,
            "approved_count": 2,
            "rejected_count": 0,
        },
    ]

    # Zero fan-out on Alpha (3 issued apps, NOT inflated by multiple history rows; 4 office actions excluding SUBMITTED/RESUBMITTED)
    assert stats_30["office_stats"] == [
        {
            "office_id": office_alpha.id,
            "office_name": "Alpha Engineering",
            "office_type": "DEPARTMENT",
            "issued_applications": 3,
            "pending_inbox": 0,
            "actions_taken": 4,
        },
        {
            "office_id": office_beta.id,
            "office_name": "Beta Registrar",
            "office_type": "ADMIN_OFFICE",
            "issued_applications": 2,
            "pending_inbox": 1,
            "actions_taken": 3,
        },
        {
            "office_id": office_gamma.id,
            "office_name": "Gamma Inactive",
            "office_type": "ADMIN_OFFICE",
            "issued_applications": 0,
            "pending_inbox": 0,
            "actions_taken": 0,
        },
    ]

    # Verify exact UTC buckets inside 30d (app_5 at -42d/-40d is excluded)
    trends_30_map = {pt["date"]: pt for pt in stats_30["trends"]}
    assert len(trends_30_map) == 30
    assert sum(pt["submitted"] for pt in stats_30["trends"]) == 4
    assert sum(pt["completed"] for pt in stats_30["trends"]) == 3
    assert trends_30_map[(today_utc - timedelta(days=2)).isoformat()] == {
        "date": (today_utc - timedelta(days=2)).isoformat(),
        "submitted": 1,
        "completed": 0,
    }
    assert trends_30_map[(today_utc - timedelta(days=1)).isoformat()] == {
        "date": (today_utc - timedelta(days=1)).isoformat(),
        "submitted": 2,
        "completed": 2,
    }
    assert trends_30_map[today_utc.isoformat()] == {
        "date": today_utc.isoformat(),
        "submitted": 1,
        "completed": 1,
    }

    # Verify 90d window picks up app_5
    r_90 = client.get("/api/admin/stats?days=90", headers=admin_headers)
    assert r_90.status_code == 200
    trends_90 = r_90.json()["trends"]
    assert len(trends_90) == 90
    trends_90_map = {pt["date"]: pt for pt in trends_90}
    assert sum(pt["submitted"] for pt in trends_90) == 5
    assert sum(pt["completed"] for pt in trends_90) == 4
    assert trends_90_map[(today_utc - timedelta(days=42)).isoformat()]["submitted"] == 1
    assert trends_90_map[(today_utc - timedelta(days=40)).isoformat()]["completed"] == 1


def test_admin_stats_subminute_precision_does_not_round_to_zero(
    client: TestClient,
    db_session: Session,
    admin_user: User,
    admin_headers: dict[str, str],
    office_factory,
    student_factory,
) -> None:
    _clear_domain_rows_in_tx(db_session, admin_user.id)

    office, _, headers_office = office_factory(name="Fast Office", office_type="DEPARTMENT")
    _, stu_headers = student_factory(department_id=office.id, academic_year=1)
    form = _publish_form(
        client,
        headers_office,
        title="Fast Form",
        nodes=[
            {"client_id": "s", "node_type": "START"},
            {"client_id": "o", "node_type": "OFFICE", "office_id": office.id},
            {"client_id": "e", "node_type": "END"},
        ],
        edges=[
            {"source_client_id": "s", "target_client_id": "o"},
            {"source_client_id": "o", "target_client_id": "e"},
        ],
    )
    app_id = client.post(
        f"/api/student/forms/{form['id']}/submit",
        headers=stu_headers,
        data={"answers_json": json.dumps({"reason": "Fast request"})},
    ).json()["id"]
    assert (
        client.post(
            f"/api/office/applications/{app_id}/action",
            headers=headers_office,
            json={"action": "APPROVE"},
        ).status_code
        == 200
    )

    now = datetime.now(timezone.utc)
    row = db_session.get(Application, app_id)
    assert row is not None
    row.submitted_at = now - timedelta(seconds=5)
    row.completed_at = now
    db_session.flush()

    r = client.get("/api/admin/stats", headers=admin_headers)
    assert r.status_code == 200
    assert r.json()["avg_processing_time_hours"] == 0.0014
