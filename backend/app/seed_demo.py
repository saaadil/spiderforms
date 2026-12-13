"""Idempotent demo dataset seeder for SpiderForms.

Usage:
    python -m app.seed_demo
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth import hash_password
from app.config import settings, verify_upload_dir
from app.crypto import (
    encrypt_and_save_file,
    validate_uploaded_bytes,
    verify_master_kek,
)
from app.dag import resolve_next_node_id, validate_workflow_dag
from app.database import SessionLocal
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
from app.schemas import FormFieldSchema

DEMO_PASSWORD = "DemoUser@123"


@dataclass(frozen=True)
class OfficeSpec:
    key: str
    name: str
    office_type: str
    email: str
    officer_name: str


@dataclass(frozen=True)
class StudentSpec:
    roll_number: str
    email: str
    full_name: str
    dept_key: str
    academic_year: int


@dataclass(frozen=True)
class AppHistoryEventSpec:
    kind: str  # "STAGE_APPROVE" | "STAGE_REJECT" | "STAGE_CORRECTION" | "RESUBMIT"
    hours_delta: int
    comment: str | None = None


@dataclass(frozen=True)
class AppScenarioSpec:
    form_key: str
    student_roll: str
    submitted_days_ago: int
    submitted_hours_ago: int
    answers: dict[str, Any]
    events: tuple[AppHistoryEventSpec, ...]
    doc_filename: str


OFFICES: tuple[OfficeSpec, ...] = (
    OfficeSpec(
        key="cse",
        name="Computer Science and Engineering",
        office_type="DEPARTMENT",
        email="cse@spiderforms.edu",
        officer_name="Dr. Rajeshwari Menon",
    ),
    OfficeSpec(
        key="ice",
        name="Instrumentation and Control Engineering",
        office_type="DEPARTMENT",
        email="ice@spiderforms.edu",
        officer_name="Dr. Karthik Sundaram",
    ),
    OfficeSpec(
        key="civil",
        name="Civil Engineering",
        office_type="DEPARTMENT",
        email="civil@spiderforms.edu",
        officer_name="Dr. Meenakshi Iyer",
    ),
    OfficeSpec(
        key="hostel",
        name="Hostel Office",
        office_type="ADMIN_OFFICE",
        email="hostel@spiderforms.edu",
        officer_name="Chief Warden Office",
    ),
    OfficeSpec(
        key="scholarship",
        name="Scholarship Office",
        office_type="ADMIN_OFFICE",
        email="scholarship@spiderforms.edu",
        officer_name="Scholarship Coordinator",
    ),
    OfficeSpec(
        key="academic",
        name="Academic Office",
        office_type="ADMIN_OFFICE",
        email="academic@spiderforms.edu",
        officer_name="Dean Academic Office",
    ),
)

STUDENTS: tuple[StudentSpec, ...] = (
    StudentSpec(
        roll_number="106125001",
        email="aarav.cse1@spiderforms.edu",
        full_name="Aarav Sharma",
        dept_key="cse",
        academic_year=1,
    ),
    StudentSpec(
        roll_number="110125002",
        email="diya.ice1@spiderforms.edu",
        full_name="Diya Nair",
        dept_key="ice",
        academic_year=1,
    ),
    StudentSpec(
        roll_number="103124003",
        email="rohan.civil2@spiderforms.edu",
        full_name="Rohan Deshmukh",
        dept_key="civil",
        academic_year=2,
    ),
    StudentSpec(
        roll_number="106123004",
        email="ananya.cse3@spiderforms.edu",
        full_name="Ananya Iyer",
        dept_key="cse",
        academic_year=3,
    ),
    StudentSpec(
        roll_number="110122005",
        email="vikram.ice4@spiderforms.edu",
        full_name="Vikram Patel",
        dept_key="ice",
        academic_year=4,
    ),
    StudentSpec(
        roll_number="106125006",
        email="sneha.cse1@spiderforms.edu",
        full_name="Sneha Kulkarni",
        dept_key="cse",
        academic_year=1,
    ),
)


def _escape_pdf_text(text: str) -> str:
    safe = text.encode("ascii", errors="replace").decode("ascii")
    return safe.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _build_demo_pdf(lines: list[str]) -> bytes:
    """Build a valid single-page PDF 1.4 document with Helvetica text and exact xref offsets."""
    stream_ops = ["BT", "/F1 11 Tf", "48 748 Td", "16 TL"]
    rendered_lines = lines or ["SpiderForms Verification Document"]
    for idx, line in enumerate(rendered_lines):
        escaped = _escape_pdf_text(line[:100])
        if idx == 0:
            stream_ops.append(f"({escaped}) Tj")
        else:
            stream_ops.append(f"T* ({escaped}) Tj")
    stream_ops.append("ET")
    stream_bytes = ("\n".join(stream_ops) + "\n").encode("ascii")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n"
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\n"
            b"endobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"endstream\nendobj\n"
        ),
    ]

    buf = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = []
    for obj in objects:
        offsets.append(len(buf))
        buf.extend(obj)

    xref_offset = len(buf)
    buf.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    buf.extend(b"0000000000 65535 f \n")
    for offset in offsets:
        buf.extend(f"{offset:010d} 00000 n \n".encode("ascii"))

    buf.extend(
        (
            f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref_offset}\n%%EOF\n"
        ).encode("ascii")
    )
    return bytes(buf)


def _cleanup_written_files(stored_names: list[str]) -> None:
    upload_dir = settings.resolved_upload_dir
    for stored_name in stored_names:
        try:
            (upload_dir / Path(stored_name).name).unlink(missing_ok=True)
        except OSError:
            pass


def _form_definitions(office_by_key: dict[str, Office]) -> list[dict[str, Any]]:
    cse_id = office_by_key["cse"].id
    hostel_id = office_by_key["hostel"].id
    scholarship_id = office_by_key["scholarship"].id
    academic_id = office_by_key["academic"].id

    return [
        {
            "key": "hostel_vacation",
            "title": "Hostel Vacation Form",
            "description": (
                "Semester-break hostel room clearance. First-year requests route dynamically "
                "through the student's home department before reaching the Hostel Office."
            ),
            "issuer_key": "hostel",
            "target_departments": None,
            "target_years": None,
            "file_field_id": "id_card_proof",
            "fields_schema": [
                {
                    "id": "hostel_block",
                    "label": "Hostel Block",
                    "type": "select",
                    "required": True,
                    "options": ["Amber", "Garnet", "Opal", "Beryl"],
                },
                {
                    "id": "room_number",
                    "label": "Room Number",
                    "type": "text",
                    "required": True,
                },
                {
                    "id": "departure_date",
                    "label": "Departure Date",
                    "type": "date",
                    "required": True,
                },
                {
                    "id": "return_date",
                    "label": "Expected Return Date",
                    "type": "date",
                    "required": True,
                },
                {
                    "id": "vacation_reason",
                    "label": "Reason for Leave",
                    "type": "textarea",
                    "required": True,
                },
                {
                    "id": "id_card_proof",
                    "label": "Hostel ID / Clearance Copy (PDF)",
                    "type": "file",
                    "required": True,
                },
            ],
            "nodes": [
                {"client": "start", "node_type": "START", "office_id": None, "pos_x": 60.0, "pos_y": 200.0},
                {
                    "client": "dyn_dept",
                    "node_type": "STUDENT_DEPARTMENT",
                    "office_id": None,
                    "pos_x": 360.0,
                    "pos_y": 80.0,
                },
                {
                    "client": "hostel",
                    "node_type": "OFFICE",
                    "office_id": hostel_id,
                    "pos_x": 680.0,
                    "pos_y": 200.0,
                },
                {"client": "end", "node_type": "END", "office_id": None, "pos_x": 980.0, "pos_y": 200.0},
            ],
            "edges": [
                {
                    "src": "start",
                    "dst": "dyn_dept",
                    "priority": 1,
                    "condition": {"field": "student.academic_year", "op": "==", "value": 1},
                },
                {"src": "start", "dst": "hostel", "priority": 0, "condition": None},
                {"src": "dyn_dept", "dst": "hostel", "priority": 0, "condition": None},
                {"src": "hostel", "dst": "end", "priority": 0, "condition": None},
            ],
        },
        {
            "key": "bonafide_cert",
            "title": "Bonafide Certificate Request",
            "description": (
                "Multi-stage verification starting at the student's home department, followed "
                "by Hostel Clearance and Scholarship Office issuance."
            ),
            "issuer_key": "scholarship",
            "target_departments": None,
            "target_years": None,
            "file_field_id": "supporting_letter",
            "fields_schema": [
                {
                    "id": "purpose",
                    "label": "Certificate Purpose",
                    "type": "select",
                    "required": True,
                    "options": [
                        "Bank Loan",
                        "Passport / Visa",
                        "External Scholarship",
                        "Internship Verification",
                    ],
                },
                {"id": "cgpa", "label": "Current CGPA", "type": "number", "required": True},
                {
                    "id": "urgent_processing",
                    "label": "Request Urgent Processing",
                    "type": "checkbox",
                    "required": True,
                },
                {
                    "id": "remarks",
                    "label": "Additional Remarks",
                    "type": "textarea",
                    "required": False,
                },
                {
                    "id": "supporting_letter",
                    "label": "Supporting Document (PDF)",
                    "type": "file",
                    "required": True,
                },
            ],
            "nodes": [
                {"client": "start", "node_type": "START", "office_id": None, "pos_x": 60.0, "pos_y": 180.0},
                {
                    "client": "dyn_dept",
                    "node_type": "STUDENT_DEPARTMENT",
                    "office_id": None,
                    "pos_x": 340.0,
                    "pos_y": 180.0,
                },
                {
                    "client": "hostel",
                    "node_type": "OFFICE",
                    "office_id": hostel_id,
                    "pos_x": 620.0,
                    "pos_y": 180.0,
                },
                {
                    "client": "scholar",
                    "node_type": "OFFICE",
                    "office_id": scholarship_id,
                    "pos_x": 900.0,
                    "pos_y": 180.0,
                },
                {"client": "end", "node_type": "END", "office_id": None, "pos_x": 1180.0, "pos_y": 180.0},
            ],
            "edges": [
                {"src": "start", "dst": "dyn_dept", "priority": 0, "condition": None},
                {"src": "dyn_dept", "dst": "hostel", "priority": 0, "condition": None},
                {"src": "hostel", "dst": "scholar", "priority": 0, "condition": None},
                {"src": "scholar", "dst": "end", "priority": 0, "condition": None},
            ],
        },
        {
            "key": "exam_od",
            "title": "Exam Compensation & On-Duty (OD) Form",
            "description": (
                "Attendance compensation request. Compound OR routing engages departmental "
                "endorsement when 3+ days are missed or event_type is National."
            ),
            "issuer_key": "academic",
            "target_departments": None,
            "target_years": None,
            "file_field_id": "od_proof",
            "fields_schema": [
                {"id": "event_name", "label": "Event Name", "type": "text", "required": True},
                {
                    "id": "event_type",
                    "label": "Event Category",
                    "type": "select",
                    "required": True,
                    "options": [
                        "Technical Symposium",
                        "Sports Meet",
                        "National",
                        "Research Conference",
                    ],
                },
                {
                    "id": "days_missed",
                    "label": "Instructional Days Missed",
                    "type": "number",
                    "required": True,
                },
                {"id": "event_date", "label": "Event Date", "type": "date", "required": True},
                {
                    "id": "od_proof",
                    "label": "Participation / Invitation Proof (PDF)",
                    "type": "file",
                    "required": True,
                },
            ],
            "nodes": [
                {"client": "start", "node_type": "START", "office_id": None, "pos_x": 60.0, "pos_y": 200.0},
                {
                    "client": "dyn_dept",
                    "node_type": "STUDENT_DEPARTMENT",
                    "office_id": None,
                    "pos_x": 360.0,
                    "pos_y": 80.0,
                },
                {
                    "client": "academic",
                    "node_type": "OFFICE",
                    "office_id": academic_id,
                    "pos_x": 680.0,
                    "pos_y": 200.0,
                },
                {"client": "end", "node_type": "END", "office_id": None, "pos_x": 980.0, "pos_y": 200.0},
            ],
            "edges": [
                {
                    "src": "start",
                    "dst": "dyn_dept",
                    "priority": 1,
                    "condition": {
                        "logic": "OR",
                        "rules": [
                            {"field": "days_missed", "op": ">=", "value": 3},
                            {"field": "event_type", "op": "==", "value": "National"},
                        ],
                    },
                },
                {"src": "start", "dst": "academic", "priority": 0, "condition": None},
                {"src": "dyn_dept", "dst": "academic", "priority": 0, "condition": None},
                {"src": "academic", "dst": "end", "priority": 0, "condition": None},
            ],
        },
        {
            "key": "cse_lab_access",
            "title": "CSE Research Lab Access Form",
            "description": "Department-restricted after-hours badge access for CSE students.",
            "issuer_key": "cse",
            "target_departments": [cse_id],
            "target_years": None,
            "file_field_id": "proposal_pdf",
            "fields_schema": [
                {
                    "id": "lab_name",
                    "label": "Target Laboratory",
                    "type": "select",
                    "required": True,
                    "options": [
                        "AI & Systems Lab",
                        "Networks Lab",
                        "Security & Crypto Lab",
                        "Robotics Lab",
                    ],
                },
                {
                    "id": "faculty_advisor",
                    "label": "Faculty Advisor",
                    "type": "text",
                    "required": True,
                },
                {
                    "id": "project_summary",
                    "label": "Project Summary",
                    "type": "textarea",
                    "required": True,
                },
                {
                    "id": "safety_ack",
                    "label": "I agree to lab safety protocols",
                    "type": "checkbox",
                    "required": True,
                },
                {
                    "id": "proposal_pdf",
                    "label": "Advisor Endorsement & Brief (PDF)",
                    "type": "file",
                    "required": True,
                },
            ],
            "nodes": [
                {"client": "start", "node_type": "START", "office_id": None, "pos_x": 60.0, "pos_y": 180.0},
                {
                    "client": "cse_stage",
                    "node_type": "OFFICE",
                    "office_id": cse_id,
                    "pos_x": 380.0,
                    "pos_y": 180.0,
                },
                {"client": "end", "node_type": "END", "office_id": None, "pos_x": 700.0, "pos_y": 180.0},
            ],
            "edges": [
                {"src": "start", "dst": "cse_stage", "priority": 0, "condition": None},
                {"src": "cse_stage", "dst": "end", "priority": 0, "condition": None},
            ],
        },
    ]


SCENARIOS: tuple[AppScenarioSpec, ...] = (
    # --- 1. Hostel Vacation Form (8 applications) ---
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="106125001",
        submitted_days_ago=22,
        submitted_hours_ago=4,
        answers={
            "hostel_block": "Amber",
            "room_number": "A-204",
            "departure_date": "2026-12-18",
            "return_date": "2027-01-08",
            "vacation_reason": "Travelling home during winter semester recess.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 10, "First-year academic calendar clear."),
            AppHistoryEventSpec("STAGE_APPROVE", 14, "Room inventory checked and cleared."),
        ),
        doc_filename="aarav_hostel_id.pdf",
    ),
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="110125002",
        submitted_days_ago=18,
        submitted_hours_ago=6,
        answers={
            "hostel_block": "Opal",
            "room_number": "O-112",
            "departure_date": "2026-12-19",
            "return_date": "2027-01-09",
            "vacation_reason": "Family trip after semester final exams.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 8, "ICE department attendance verified."),
            AppHistoryEventSpec("STAGE_APPROVE", 28, "Key deposit recorded."),
        ),
        doc_filename="diya_hostel_id.pdf",
    ),
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="106123004",
        submitted_days_ago=15,
        submitted_hours_ago=2,
        answers={
            "hostel_block": "Garnet",
            "room_number": "G-318",
            "departure_date": "2026-12-16",
            "return_date": "2027-01-10",
            "vacation_reason": "Winter research fellowship travel.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 6, "Senior student direct hostel clearance."),
        ),
        doc_filename="ananya_hostel_id.pdf",
    ),
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="103124003",
        submitted_days_ago=11,
        submitted_hours_ago=3,
        answers={
            "hostel_block": "Beryl",
            "room_number": "B-109",
            "departure_date": "2026-12-10",
            "return_date": "2027-01-02",
            "vacation_reason": "Early departure request before exam audit.",
        },
        events=(
            AppHistoryEventSpec(
                "STAGE_REJECT",
                12,
                "Requested departure date overlaps mandatory hostel safety audit.",
            ),
        ),
        doc_filename="rohan_hostel_id.pdf",
    ),
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="106125006",
        submitted_days_ago=4,
        submitted_hours_ago=2,
        answers={
            "hostel_block": "Opal",
            "room_number": "O-221",
            "departure_date": "2026-12-20",
            "return_date": "2027-01-11",
            "vacation_reason": "First-year winter break leave.",
        },
        events=(),
        doc_filename="sneha_hostel_id.pdf",
    ),
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="110125002",
        submitted_days_ago=3,
        submitted_hours_ago=5,
        answers={
            "hostel_block": "Opal",
            "room_number": "O-112",
            "departure_date": "2026-12-21",
            "return_date": "2027-01-12",
            "vacation_reason": "Medical checkup followed by winter recess.",
        },
        events=(),
        doc_filename="diya_vacation_proof.pdf",
    ),
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="103124003",
        submitted_days_ago=2,
        submitted_hours_ago=4,
        answers={
            "hostel_block": "Beryl",
            "room_number": "B-109",
            "departure_date": "2026-12-22",
            "return_date": "2027-01-12",
            "vacation_reason": "Resubmitted vacation dates after final lab.",
        },
        events=(),
        doc_filename="rohan_updated_id.pdf",
    ),
    AppScenarioSpec(
        form_key="hostel_vacation",
        student_roll="110122005",
        submitted_days_ago=1,
        submitted_hours_ago=10,
        answers={
            "hostel_block": "Garnet",
            "room_number": "G-405",
            "departure_date": "2026-12-21",
            "return_date": "2027-01-05",
            "vacation_reason": "Outstation placement interview and recess.",
        },
        events=(
            AppHistoryEventSpec(
                "STAGE_CORRECTION",
                4,
                "Please attach warden counter-signed hostel clearance slip.",
            ),
        ),
        doc_filename="vikram_hostel_slip.pdf",
    ),
    # --- 2. Bonafide Certificate Request (6 applications) ---
    AppScenarioSpec(
        form_key="bonafide_cert",
        student_roll="106123004",
        submitted_days_ago=24,
        submitted_hours_ago=2,
        answers={
            "purpose": "Passport / Visa",
            "cgpa": 9.15,
            "urgent_processing": True,
            "remarks": "Embassy visa appointment scheduled next month.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 6, "Academic enrollment verified by CSE."),
            AppHistoryEventSpec("STAGE_APPROVE", 18, "No hostel dues."),
            AppHistoryEventSpec("STAGE_APPROVE", 24, "Bonafide certificate issued."),
        ),
        doc_filename="ananya_passport_support.pdf",
    ),
    AppScenarioSpec(
        form_key="bonafide_cert",
        student_roll="110122005",
        submitted_days_ago=20,
        submitted_hours_ago=4,
        answers={
            "purpose": "External Scholarship",
            "cgpa": 8.72,
            "urgent_processing": False,
            "remarks": "Required for central merit scholarship renewal.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 12, "ICE records confirmed."),
            AppHistoryEventSpec("STAGE_APPROVE", 24, "Hostel residency active."),
            AppHistoryEventSpec("STAGE_APPROVE", 36, "Scholarship endorsement issued."),
        ),
        doc_filename="vikram_scholarship_doc.pdf",
    ),
    AppScenarioSpec(
        form_key="bonafide_cert",
        student_roll="103124003",
        submitted_days_ago=14,
        submitted_hours_ago=5,
        answers={
            "purpose": "Bank Loan",
            "cgpa": 7.85,
            "urgent_processing": True,
            "remarks": "Education loan annual continuation submission.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 8, "Department verification complete."),
            AppHistoryEventSpec("STAGE_REJECT", 10, "Pending mess fee ledger clearance required."),
        ),
        doc_filename="rohan_loan_support.pdf",
    ),
    AppScenarioSpec(
        form_key="bonafide_cert",
        student_roll="106125001",
        submitted_days_ago=5,
        submitted_hours_ago=10,
        answers={
            "purpose": "Internship Verification",
            "cgpa": 8.9,
            "urgent_processing": False,
            "remarks": "Winter remote internship onboarding check.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 4, "CSE verified good standing."),
            AppHistoryEventSpec("STAGE_APPROVE", 10, "Hostel resident confirmed."),
            AppHistoryEventSpec("STAGE_APPROVE", 12, "Certificate issued."),
        ),
        doc_filename="aarav_internship_letter.pdf",
    ),
    AppScenarioSpec(
        form_key="bonafide_cert",
        student_roll="110125002",
        submitted_days_ago=2,
        submitted_hours_ago=20,
        answers={
            "purpose": "External Scholarship",
            "cgpa": 9.05,
            "urgent_processing": True,
            "remarks": "State engineering scholarship documentation.",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 5, "ICE department cleared."),
            AppHistoryEventSpec("STAGE_APPROVE", 8, "Hostel clearance signed."),
        ),
        doc_filename="diya_scholarship_letter.pdf",
    ),
    AppScenarioSpec(
        form_key="bonafide_cert",
        student_roll="103124003",
        submitted_days_ago=1,
        submitted_hours_ago=3,
        answers={
            "purpose": "Bank Loan",
            "cgpa": 7.9,
            "urgent_processing": False,
            "remarks": "Cleared mess dues; reapplying for bank loan letter.",
        },
        events=(),
        doc_filename="rohan_bank_support.pdf",
    ),
    # --- 3. Exam Compensation & On-Duty (OD) Form (7 applications) ---
    AppScenarioSpec(
        form_key="exam_od",
        student_roll="106125001",
        submitted_days_ago=21,
        submitted_hours_ago=4,
        answers={
            "event_name": "Inter-NIT Systems Hackathon",
            "event_type": "Technical Symposium",
            "days_missed": 4,
            "event_date": "2026-11-22",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 5, "3+ days missed endorsed by CSE HoD."),
            AppHistoryEventSpec("STAGE_APPROVE", 15, "OD attendance credited."),
        ),
        doc_filename="aarav_hackathon_od.pdf",
    ),
    AppScenarioSpec(
        form_key="exam_od",
        student_roll="110125002",
        submitted_days_ago=16,
        submitted_hours_ago=6,
        answers={
            "event_name": "National Robotics Nationals",
            "event_type": "National",
            "days_missed": 1,
            "event_date": "2026-11-27",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 4, "National event routed via dept approved."),
            AppHistoryEventSpec("STAGE_APPROVE", 14, "Academic Office OD granted."),
        ),
        doc_filename="diya_nationals_od.pdf",
    ),
    AppScenarioSpec(
        form_key="exam_od",
        student_roll="103124003",
        submitted_days_ago=13,
        submitted_hours_ago=3,
        answers={
            "event_name": "Inter-Department Athletics",
            "event_type": "Sports Meet",
            "days_missed": 2,
            "event_date": "2026-11-30",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 8, "Direct <3d non-national OD approved."),
        ),
        doc_filename="rohan_sports_od.pdf",
    ),
    AppScenarioSpec(
        form_key="exam_od",
        student_roll="110122005",
        submitted_days_ago=9,
        submitted_hours_ago=5,
        answers={
            "event_name": "IEEE Control Workshop",
            "event_type": "Research Conference",
            "days_missed": 5,
            "event_date": "2026-12-03",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 6, "ICE forwarded for Academic review."),
            AppHistoryEventSpec(
                "STAGE_REJECT",
                12,
                "Conference acceptance letter missing faculty co-author endorsement.",
            ),
        ),
        doc_filename="vikram_ieee_od.pdf",
    ),
    AppScenarioSpec(
        form_key="exam_od",
        student_roll="106123004",
        submitted_days_ago=4,
        submitted_hours_ago=18,
        answers={
            "event_name": "Smart India Hackathon Finals",
            "event_type": "National",
            "days_missed": 3,
            "event_date": "2026-12-09",
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 3, "National team participation verified."),
            AppHistoryEventSpec("STAGE_APPROVE", 7, "Approved for full OD."),
        ),
        doc_filename="ananya_sih_od.pdf",
    ),
    AppScenarioSpec(
        form_key="exam_od",
        student_roll="106125006",
        submitted_days_ago=3,
        submitted_hours_ago=10,
        answers={
            "event_name": "Regional Cloud Summit",
            "event_type": "Technical Symposium",
            "days_missed": 4,
            "event_date": "2026-12-10",
        },
        events=(
            AppHistoryEventSpec(
                "STAGE_CORRECTION",
                6,
                "Upload official event schedule showing session timings.",
            ),
        ),
        doc_filename="sneha_cloud_od.pdf",
    ),
    AppScenarioSpec(
        form_key="exam_od",
        student_roll="103124003",
        submitted_days_ago=1,
        submitted_hours_ago=8,
        answers={
            "event_name": "South Zone Rowing Trial",
            "event_type": "Sports Meet",
            "days_missed": 1,
            "event_date": "2026-12-12",
        },
        events=(),
        doc_filename="rohan_rowing_od.pdf",
    ),
    # --- 4. CSE Research Lab Access Form (5 applications) ---
    AppScenarioSpec(
        form_key="cse_lab_access",
        student_roll="106123004",
        submitted_days_ago=23,
        submitted_hours_ago=4,
        answers={
            "lab_name": "Security & Crypto Lab",
            "faculty_advisor": "Prof. S. Subramanian",
            "project_summary": "Benchmarking post-quantum authenticated key exchange primitives.",
            "safety_ack": True,
        },
        events=(
            AppHistoryEventSpec(
                "STAGE_CORRECTION",
                4,
                "Add faculty advisor room number and project duration.",
            ),
            AppHistoryEventSpec(
                "RESUBMIT",
                3,
                "Updated advisor details in proposal PDF.",
            ),
            AppHistoryEventSpec(
                "STAGE_APPROVE",
                5,
                "Lab badge access provisioned through spring semester.",
            ),
        ),
        doc_filename="ananya_crypto_proposal.pdf",
    ),
    AppScenarioSpec(
        form_key="cse_lab_access",
        student_roll="106125001",
        submitted_days_ago=10,
        submitted_hours_ago=5,
        answers={
            "lab_name": "Robotics Lab",
            "faculty_advisor": "Dr. N. Krishnamurthy",
            "project_summary": "Autonomous campus rover SLAM evaluation.",
            "safety_ack": True,
        },
        events=(
            AppHistoryEventSpec(
                "STAGE_REJECT",
                16,
                "Direct lab keycard access requires completed freshman workshop training.",
            ),
        ),
        doc_filename="aarav_robotics_brief.pdf",
    ),
    AppScenarioSpec(
        form_key="cse_lab_access",
        student_roll="106125006",
        submitted_days_ago=5,
        submitted_hours_ago=12,
        answers={
            "lab_name": "AI & Systems Lab",
            "faculty_advisor": "Dr. Rajeshwari Menon",
            "project_summary": "Compiled CUDA kernel profiling under Faculty Mentorship Scheme.",
            "safety_ack": True,
        },
        events=(
            AppHistoryEventSpec("STAGE_APPROVE", 4, "Mentor sign-off verified; badge active."),
        ),
        doc_filename="sneha_ai_proposal.pdf",
    ),
    AppScenarioSpec(
        form_key="cse_lab_access",
        student_roll="106123004",
        submitted_days_ago=3,
        submitted_hours_ago=6,
        answers={
            "lab_name": "Networks Lab",
            "faculty_advisor": "Prof. V. Narayanan",
            "project_summary": "P4 programmable switch packet pacing telemetry experiments.",
            "safety_ack": True,
        },
        events=(),
        doc_filename="ananya_networks_brief.pdf",
    ),
    AppScenarioSpec(
        form_key="cse_lab_access",
        student_roll="106125001",
        submitted_days_ago=2,
        submitted_hours_ago=5,
        answers={
            "lab_name": "AI & Systems Lab",
            "faculty_advisor": "Dr. Rajeshwari Menon",
            "project_summary": "Completed safety workshop; requesting supervised cluster access.",
            "safety_ack": True,
        },
        events=(),
        doc_filename="aarav_ai_lab_brief.pdf",
    ),
)


def _create_encrypted_pdf_doc(
    *,
    application_id: int,
    field_id: str,
    filename: str,
    uploaded_at: datetime,
    pdf_lines: list[str],
    written_files: list[str],
) -> Document:
    pdf_bytes = _build_demo_pdf(pdf_lines)
    mime_type = validate_uploaded_bytes(pdf_bytes)
    stored_uuid_name, encrypted_dek, file_nonce = encrypt_and_save_file(pdf_bytes)
    written_files.append(stored_uuid_name)
    return Document(
        application_id=application_id,
        field_id=field_id,
        original_filename=filename,
        stored_uuid_name=stored_uuid_name,
        mime_type=mime_type,
        encrypted_dek=encrypted_dek,
        file_nonce=file_nonce,
        file_size=len(pdf_bytes),
        uploaded_at=uploaded_at,
    )


def seed_demo(db: Session) -> dict[str, Any]:
    """Idempotently populate realistic campus offices, students, forms, and applications."""
    verify_master_kek()
    verify_upload_dir()

    now = datetime.now(timezone.utc)
    demo_password_hash = hash_password(DEMO_PASSWORD)
    written_files: list[str] = []

    summary: dict[str, Any] = {
        "offices": {"created": 0, "existing": 0},
        "office_users": {"created": 0, "existing": 0},
        "students": {"created": 0, "existing": 0},
        "forms": {"created": 0, "existing": 0},
        "applications": {"created": 0, "existing": 0},
        "documents": {"created": 0, "existing": 0},
        "history_entries": {"created": 0, "existing": 0},
        "files_written": 0,
    }

    office_by_key: dict[str, Office] = {}
    office_by_id: dict[int, Office] = {}
    office_user_by_office_id: dict[int, User] = {}
    student_by_roll: dict[str, User] = {}
    form_meta_by_key: dict[str, tuple[Form, str]] = {}

    try:
        # 1. Seed Offices + linked OFFICE accounts
        for spec in OFFICES:
            office = db.scalar(
                select(Office).where(func.lower(Office.name) == spec.name.lower())
            )
            if office is None:
                office = Office(
                    name=spec.name,
                    office_type=spec.office_type,
                    is_active=True,
                )
                db.add(office)
                db.flush()
                summary["offices"]["created"] += 1
            else:
                summary["offices"]["existing"] += 1

            office_by_key[spec.key] = office
            office_by_id[office.id] = office

            office_user = db.scalar(select(User).where(User.office_id == office.id))
            if office_user is None:
                office_user = db.scalar(
                    select(User).where(User.email == spec.email.lower())
                )
            if office_user is None:
                office_user = User(
                    email=spec.email.lower(),
                    full_name=spec.officer_name,
                    password_hash=demo_password_hash,
                    role="OFFICE",
                    office_id=office.id,
                    is_active=True,
                )
                db.add(office_user)
                db.flush()
                summary["office_users"]["created"] += 1
            else:
                summary["office_users"]["existing"] += 1

            office_user_by_office_id[office.id] = office_user

        # 2. Seed Students
        for spec in STUDENTS:
            student = db.scalar(
                select(User).where(
                    (User.roll_number == spec.roll_number)
                    | (User.email == spec.email.lower())
                )
            )
            if student is None:
                student = User(
                    roll_number=spec.roll_number,
                    email=spec.email.lower(),
                    full_name=spec.full_name,
                    password_hash=demo_password_hash,
                    role="STUDENT",
                    department_id=office_by_key[spec.dept_key].id,
                    academic_year=spec.academic_year,
                    is_active=True,
                )
                db.add(student)
                db.flush()
                summary["students"]["created"] += 1
            else:
                summary["students"]["existing"] += 1

            student_by_roll[spec.roll_number] = student

        # 3. Seed Published Forms & validated DAG workflows
        for fdef in _form_definitions(office_by_key):
            issuer = office_by_key[fdef["issuer_key"]]
            form = db.scalar(
                select(Form).where(
                    Form.title == fdef["title"],
                    Form.issued_by_office_id == issuer.id,
                )
            )
            if form is None:
                validated_fields = [
                    FormFieldSchema.model_validate(item).model_dump()
                    for item in fdef["fields_schema"]
                ]
                form = Form(
                    title=fdef["title"],
                    description=fdef["description"],
                    issued_by_office_id=issuer.id,
                    fields_schema=validated_fields,
                    target_departments=fdef["target_departments"],
                    target_years=fdef["target_years"],
                    is_published=True,
                    is_closed=False,
                )
                db.add(form)
                db.flush()

                node_by_client: dict[str, WorkflowNode] = {}
                node_dicts: list[dict[str, Any]] = []
                for nd in fdef["nodes"]:
                    node = WorkflowNode(
                        form_id=form.id,
                        office_id=nd["office_id"],
                        node_type=nd["node_type"],
                        pos_x=nd["pos_x"],
                        pos_y=nd["pos_y"],
                    )
                    db.add(node)
                    db.flush()
                    node_by_client[nd["client"]] = node
                    node_dicts.append(
                        {
                            "id": node.id,
                            "office_id": node.office_id,
                            "node_type": node.node_type,
                        }
                    )

                edge_dicts: list[dict[str, Any]] = []
                for ed in fdef["edges"]:
                    edge = WorkflowEdge(
                        form_id=form.id,
                        source_node_id=node_by_client[ed["src"]].id,
                        target_node_id=node_by_client[ed["dst"]].id,
                        priority=ed["priority"],
                        condition=ed["condition"],
                    )
                    db.add(edge)
                    db.flush()
                    edge_dicts.append(
                        {
                            "source_node_id": edge.source_node_id,
                            "target_node_id": edge.target_node_id,
                            "priority": edge.priority,
                            "condition": edge.condition,
                        }
                    )

                validate_workflow_dag(node_dicts, edge_dicts)
                summary["forms"]["created"] += 1
            else:
                summary["forms"]["existing"] += 1

            form_meta_by_key[fdef["key"]] = (form, fdef["file_field_id"])

        # 4. Preload workflow DAGs per form for application playback
        form_dag_cache: dict[
            int, tuple[WorkflowNode, dict[int, WorkflowNode], list[dict[str, Any]]]
        ] = {}
        for form, _ in form_meta_by_key.values():
            nodes = list(
                db.scalars(
                    select(WorkflowNode).where(WorkflowNode.form_id == form.id)
                ).all()
            )
            edges = list(
                db.scalars(
                    select(WorkflowEdge)
                    .where(WorkflowEdge.form_id == form.id)
                    .order_by(WorkflowEdge.priority.asc(), WorkflowEdge.id.asc())
                ).all()
            )
            start_node = next(n for n in nodes if n.node_type == "START")
            node_map = {n.id: n for n in nodes}
            edge_dicts = [
                {
                    "source_node_id": e.source_node_id,
                    "target_node_id": e.target_node_id,
                    "priority": e.priority,
                    "condition": e.condition,
                }
                for e in edges
            ]
            form_dag_cache[form.id] = (start_node, node_map, edge_dicts)

        # 5. Track which forms already have applications so re-runs are strict no-ops
        forms_with_existing_apps: set[int] = set()
        for form, _ in form_meta_by_key.values():
            existing_apps = (
                db.scalar(
                    select(func.count(Application.id)).where(
                        Application.form_id == form.id
                    )
                )
                or 0
            )
            if existing_apps > 0:
                forms_with_existing_apps.add(form.id)
                summary["applications"]["existing"] += int(existing_apps)
                existing_docs = (
                    db.scalar(
                        select(func.count(Document.id))
                        .join(Application, Document.application_id == Application.id)
                        .where(Application.form_id == form.id)
                    )
                    or 0
                )
                existing_hist = (
                    db.scalar(
                        select(func.count(ApplicationHistory.id))
                        .join(
                            Application,
                            ApplicationHistory.application_id == Application.id,
                        )
                        .where(Application.form_id == form.id)
                    )
                    or 0
                )
                summary["documents"]["existing"] += int(existing_docs)
                summary["history_entries"]["existing"] += int(existing_hist)

        # 6. Seed realistic applications along each form's actual DAG
        for scenario in SCENARIOS:
            form, file_field_id = form_meta_by_key[scenario.form_key]
            if form.id in forms_with_existing_apps:
                continue

            student = student_by_roll[scenario.student_roll]
            start_node, node_map, edge_dicts = form_dag_cache[form.id]
            routing_ctx: dict[str, Any] = dict(scenario.answers)
            if student.academic_year is not None:
                routing_ctx["student.academic_year"] = student.academic_year
            if student.department_id is not None:
                routing_ctx["student.department_id"] = student.department_id

            submitted_at = now - timedelta(
                days=scenario.submitted_days_ago,
                hours=scenario.submitted_hours_ago,
            )

            first_node_id = resolve_next_node_id(start_node.id, edge_dicts, routing_ctx)
            current_node = node_map[first_node_id]

            def _resolve_office_id(
                node: WorkflowNode, student_dept_id: int | None = student.department_id
            ) -> int | None:
                if node.node_type == "OFFICE":
                    return node.office_id
                if node.node_type == "STUDENT_DEPARTMENT":
                    return student_dept_id
                return None

            app_row = Application(
                form_id=form.id,
                student_id=student.id,
                answers=dict(scenario.answers),
                status="IN_PROGRESS",
                current_node_id=current_node.id,
                current_office_id=_resolve_office_id(current_node),
                submitted_at=submitted_at,
                completed_at=None,
            )
            db.add(app_row)
            db.flush()
            summary["applications"]["created"] += 1

            # Initial submission history entry
            db.add(
                ApplicationHistory(
                    application_id=app_row.id,
                    actor_user_id=student.id,
                    stage_office_id=None,
                    action="SUBMITTED",
                    comment=None,
                    timestamp=submitted_at,
                )
            )
            summary["history_entries"]["created"] += 1

            # Encrypted PDF document attachment
            pdf_lines = [
                f"SpiderForms Verification Document - {form.title}",
                f"Applicant: {student.full_name} ({student.roll_number})",
                f"Submitted (UTC): {submitted_at.strftime('%Y-%m-%d %H:%M UTC')}",
            ] + [f"{k}: {v}" for k, v in scenario.answers.items()]
            doc_row = _create_encrypted_pdf_doc(
                application_id=app_row.id,
                field_id=file_field_id,
                filename=scenario.doc_filename,
                uploaded_at=submitted_at,
                pdf_lines=pdf_lines,
                written_files=written_files,
            )
            db.add(doc_row)
            summary["documents"]["created"] += 1

            # Walk workflow lifecycle events chronologically
            cursor_ts = submitted_at
            for event_spec in scenario.events:
                cursor_ts = cursor_ts + timedelta(hours=event_spec.hours_delta)
                if event_spec.kind == "RESUBMIT":
                    db.add(
                        ApplicationHistory(
                            application_id=app_row.id,
                            actor_user_id=student.id,
                            stage_office_id=None,
                            action="RESUBMITTED",
                            comment=event_spec.comment,
                            timestamp=cursor_ts,
                        )
                    )
                    app_row.status = "IN_PROGRESS"
                    summary["history_entries"]["created"] += 1
                    continue

                stage_office_id = _resolve_office_id(current_node)
                if stage_office_id is None:
                    raise RuntimeError(
                        f"Cannot execute {event_spec.kind} on {current_node.node_type} node"
                    )
                actor_user = office_user_by_office_id[stage_office_id]

                if event_spec.kind == "STAGE_APPROVE":
                    db.add(
                        ApplicationHistory(
                            application_id=app_row.id,
                            actor_user_id=actor_user.id,
                            stage_office_id=stage_office_id,
                            action="APPROVED",
                            comment=event_spec.comment,
                            timestamp=cursor_ts,
                        )
                    )
                    summary["history_entries"]["created"] += 1
                    next_id = resolve_next_node_id(
                        current_node.id, edge_dicts, routing_ctx
                    )
                    current_node = node_map[next_id]
                    if current_node.node_type == "END":
                        app_row.status = "APPROVED"
                        app_row.current_node_id = None
                        app_row.current_office_id = None
                        app_row.completed_at = cursor_ts
                    else:
                        app_row.status = "IN_PROGRESS"
                        app_row.current_node_id = current_node.id
                        app_row.current_office_id = _resolve_office_id(current_node)
                elif event_spec.kind == "STAGE_REJECT":
                    db.add(
                        ApplicationHistory(
                            application_id=app_row.id,
                            actor_user_id=actor_user.id,
                            stage_office_id=stage_office_id,
                            action="REJECTED",
                            comment=event_spec.comment,
                            timestamp=cursor_ts,
                        )
                    )
                    summary["history_entries"]["created"] += 1
                    app_row.status = "REJECTED"
                    app_row.current_node_id = None
                    app_row.current_office_id = None
                    app_row.completed_at = cursor_ts
                elif event_spec.kind == "STAGE_CORRECTION":
                    db.add(
                        ApplicationHistory(
                            application_id=app_row.id,
                            actor_user_id=actor_user.id,
                            stage_office_id=stage_office_id,
                            action="CORRECTION_REQUESTED",
                            comment=event_spec.comment,
                            timestamp=cursor_ts,
                        )
                    )
                    summary["history_entries"]["created"] += 1
                    app_row.status = "CORRECTION_REQUIRED"
                    app_row.current_node_id = current_node.id
                    app_row.current_office_id = stage_office_id

        db.commit()
    except Exception:
        db.rollback()
        _cleanup_written_files(written_files)
        raise

    summary["files_written"] = len(written_files)
    return summary


def main() -> None:
    db = SessionLocal()
    try:
        summary = seed_demo(db)
    finally:
        db.close()

    print("=== SpiderForms Demo Seed Summary ===")
    for entity in (
        "offices",
        "office_users",
        "students",
        "forms",
        "applications",
        "documents",
        "history_entries",
    ):
        counts = summary[entity]
        print(
            f"  {entity:16s} -> created: {counts['created']:3d}, existing: {counts['existing']:3d}"
        )
    print(f"  encrypted_files  -> newly written: {summary['files_written']}")
    print("\n=== Demo Credentials ===")
    print("  Admin   : Configured via SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD in .env")
    print(f"  Offices : password = {DEMO_PASSWORD}")
    for spec in OFFICES:
        print(f"    - {spec.email:30s} ({spec.name} [{spec.office_type}])")
    print(f"  Students: password = {DEMO_PASSWORD} (login via roll number or email)")
    for spec in STUDENTS:
        print(
            f"    - {spec.roll_number} / {spec.email:28s} ({spec.full_name}, {spec.dept_key.upper()} Year {spec.academic_year})"
        )


if __name__ == "__main__":
    main()
