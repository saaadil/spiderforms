import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth import verify_password
from app.config import settings
from app.crypto import decrypt_stored_file
from app.models import Application, ApplicationHistory, Document, Form, Office, User
from app.seed_demo import DEMO_PASSWORD, _build_demo_pdf, seed_demo


def test_seed_demo_is_idempotent_and_populates_valid_analytics_and_encrypted_pdfs(
    client: TestClient,
    db_session: Session,
    admin_headers: dict[str, str],
    monkeypatch,
    tmp_path: Path,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    # First run seeds all entities & encrypted PDFs cleanly
    first_summary = seed_demo(db_session)
    assert first_summary["offices"] == {"created": 6, "existing": 0}
    assert first_summary["office_users"] == {"created": 6, "existing": 0}
    assert first_summary["students"] == {"created": 6, "existing": 0}
    assert first_summary["forms"] == {"created": 4, "existing": 0}
    assert 24 <= first_summary["applications"]["created"] <= 28
    assert first_summary["documents"]["created"] == first_summary["applications"]["created"]
    assert first_summary["files_written"] == first_summary["applications"]["created"]

    enc_files_after_run1 = sorted(p.name for p in tmp_path.glob("*.enc"))
    assert len(enc_files_after_run1) == first_summary["applications"]["created"]

    # Second run is a strict no-op on DB rows and .enc disk files
    second_summary = seed_demo(db_session)
    assert second_summary["offices"] == {"created": 0, "existing": 6}
    assert second_summary["office_users"] == {"created": 0, "existing": 6}
    assert second_summary["students"] == {"created": 0, "existing": 6}
    assert second_summary["forms"] == {"created": 0, "existing": 4}
    assert second_summary["applications"]["created"] == 0
    assert (
        second_summary["applications"]["existing"]
        == first_summary["applications"]["created"]
    )
    assert second_summary["files_written"] == 0
    assert sorted(p.name for p in tmp_path.glob("*.enc")) == enc_files_after_run1

    # Password verification works for seeded offices & students
    hostel_user = db_session.scalar(
        select(User).where(User.email == "hostel@spiderforms.edu")
    )
    assert hostel_user is not None
    assert verify_password(DEMO_PASSWORD, hostel_user.password_hash)

    r_login = client.post(
        "/api/auth/login",
        json={"identifier": "106125001", "password": DEMO_PASSWORD},
    )
    assert r_login.status_code == 200
    assert r_login.json()["user"]["roll_number"] == "106125001"

    # Admin analytics returns populated KPIs, form completions, office stats, and trends for both 7d and 30d
    for window in (7, 30):
        r_stats = client.get(f"/api/admin/stats?days={window}", headers=admin_headers)
        assert r_stats.status_code == 200, r_stats.text
        stats = r_stats.json()
        assert stats["total_offices"] >= 6
        assert stats["total_students"] >= 6
        assert stats["published_forms"] >= 4
        assert stats["total_applications"] >= 26
        assert stats["completed_applications"] >= 10
        assert stats["avg_processing_time_hours"] is not None
        assert stats["avg_processing_time_hours"] >= 2.0
        assert len(stats["completed_by_form"]) == 4
        assert len(stats["office_stats"]) >= 6
        assert sum(pt["submitted"] for pt in stats["trends"]) >= (
            10 if window == 7 else 24
        )
        assert sum(pt["completed"] for pt in stats["trends"]) >= (
            3 if window == 7 else 10
        )

    # All 4 application statuses are represented
    status_counts = dict(
        db_session.execute(
            select(Application.status, func.count(Application.id)).group_by(
                Application.status
            )
        ).all()
    )
    assert status_counts["APPROVED"] >= 10
    assert status_counts["REJECTED"] >= 3
    assert status_counts["IN_PROGRESS"] >= 6
    assert status_counts["CORRECTION_REQUIRED"] >= 2

    # Hostel Vacation 1st-year student submission sits in CSE dynamic inbox, not Hostel
    cse_office = db_session.scalar(
        select(Office).where(Office.name == "Computer Science and Engineering")
    )
    assert cse_office is not None
    r_hostel_login = client.post(
        "/api/auth/login",
        json={"identifier": "hostel@spiderforms.edu", "password": DEMO_PASSWORD},
    )
    assert r_hostel_login.status_code == 200
    hostel_headers = {"Authorization": f"Bearer {r_hostel_login.json()['access_token']}"}

    r_cse_login = client.post(
        "/api/auth/login",
        json={"identifier": "cse@spiderforms.edu", "password": DEMO_PASSWORD},
    )
    assert r_cse_login.status_code == 200
    cse_headers = {"Authorization": f"Bearer {r_cse_login.json()['access_token']}"}

    cse_inbox = client.get("/api/office/inbox", headers=cse_headers).json()
    assert any(item["form_title"] == "Hostel Vacation Form" for item in cse_inbox)

    hostel_inbox = client.get("/api/office/inbox", headers=hostel_headers).json()
    assert any(item["form_title"] == "Hostel Vacation Form" for item in hostel_inbox)

    # Seeded encrypted PDF decrypts and downloads via API as valid %PDF-1.4
    doc = db_session.scalar(select(Document).order_by(Document.id.asc()).limit(1))
    assert doc is not None
    raw_decrypted = decrypt_stored_file(
        doc.stored_uuid_name, doc.encrypted_dek, doc.file_nonce
    )
    assert raw_decrypted.startswith(b"%PDF-1.4\n")
    assert b"%%EOF" in raw_decrypted

    r_dl = client.get(f"/api/documents/{doc.id}/download", headers=admin_headers)
    assert r_dl.status_code == 200
    assert r_dl.headers["content-type"].startswith("application/pdf")
    assert r_dl.content.startswith(b"%PDF-1.4\n")

    # Sanity check forms & history exist
    assert db_session.scalar(select(func.count(Form.id))) >= 4
    assert db_session.scalar(select(func.count(ApplicationHistory.id))) >= 40

    # Live Fix & Resubmit works against seeded CORRECTION_REQUIRED application
    r_vikram_login = client.post(
        "/api/auth/login",
        json={"identifier": "110122005", "password": DEMO_PASSWORD},
    )
    assert r_vikram_login.status_code == 200
    vikram_headers = {
        "Authorization": f"Bearer {r_vikram_login.json()['access_token']}"
    }
    vikram_apps = client.get(
        "/api/student/applications?status=CORRECTION_REQUIRED",
        headers=vikram_headers,
    ).json()
    assert len(vikram_apps) == 1
    corr_app_id = vikram_apps[0]["id"]
    corr_detail = client.get(
        f"/api/student/applications/{corr_app_id}", headers=vikram_headers
    ).json()

    r_resub = client.post(
        f"/api/student/applications/{corr_app_id}/resubmit",
        headers=vikram_headers,
        data={
            "answers_json": json.dumps(corr_detail["answers"]),
            "comment": "Attached counter-signed clearance slip",
        },
    )
    assert r_resub.status_code == 200, r_resub.text
    assert r_resub.json()["status"] == "IN_PROGRESS"

    # Live approve advances 1st-year Hostel Vacation app from CSE dynamic stage to Hostel Office
    cse_vacation_item = next(
        item for item in cse_inbox if item["form_title"] == "Hostel Vacation Form"
    )
    r_cse_approve = client.post(
        f"/api/office/applications/{cse_vacation_item['id']}/action",
        headers=cse_headers,
        json={"action": "APPROVE", "comment": "Approved by CSE"},
    )
    assert r_cse_approve.status_code == 200, r_cse_approve.text
    assert r_cse_approve.json()["current_office_name"] == "Hostel Office"

    # PDF builder properly escapes parentheses and backslashes
    pdf_bytes = _build_demo_pdf(["Amount (INR): 1500 \\ Ref #42"])
    assert b"Amount \\(INR\\): 1500 \\\\ Ref #42" in pdf_bytes
    assert b"xref\n" in pdf_bytes


def test_seed_demo_cleans_up_written_enc_files_on_commit_error(
    db_session: Session,
    monkeypatch,
    tmp_path: Path,
):
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))

    def _boom_commit():
        assert len(list(tmp_path.glob("*.enc"))) > 0
        raise RuntimeError("simulated commit failure")

    monkeypatch.setattr(db_session, "commit", _boom_commit)

    with pytest.raises(RuntimeError, match="simulated commit failure"):
        seed_demo(db_session)

    assert list(tmp_path.glob("*.enc")) == []
