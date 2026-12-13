import json
import math
import re
import urllib.parse
from datetime import date
from pathlib import Path

from cryptography.exceptions import InvalidTag
from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from fastapi import Form as FormField
from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.auth import require_roles
from app.config import settings
from app.crypto import (
    decrypt_stored_file,
    encrypt_and_save_file,
    validate_uploaded_bytes,
)
from app.dag import resolve_next_node_id
from app.database import get_db
from app.models import (
    Application,
    ApplicationHistory,
    Document,
    Form,
    Office,
    User,
    WorkflowEdge,
    WorkflowNode,
    utcnow,
)
from app.schemas import (
    ApplicationDetailResponse,
    ApplicationHistoryResponse,
    ApplicationStatus,
    ApplicationSummaryResponse,
    DocumentMetadataResponse,
    OfficeActionRequest,
    build_ilike_pattern,
)

router = APIRouter(prefix="/api")

DATE_PATTERN = re.compile(r"\d{4}-\d{2}-\d{2}")
FILENAME_BAD_CHARS = re.compile(r"[^A-Za-z0-9._ -]")
MAX_TEXT_LENGTH = 5000
INLINE_PREVIEW_MIME_TYPES = frozenset(
    {"application/pdf", "image/png", "image/jpeg", "image/webp"}
)


def _reject_non_finite_json(token: str) -> None:
    raise ValueError(f"Invalid JSON numeric constant: {token}")


def _validate_field_value(field_id: str, fdef: dict, val: object) -> object:
    """Validate and normalize a single non-file answer value against its field schema."""
    ftype = fdef["type"]

    if ftype == "number":
        if (
            isinstance(val, bool)
            or not isinstance(val, (int, float))
            or not math.isfinite(val)
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' must be a finite number",
            )
        return val

    if ftype == "checkbox":
        if not isinstance(val, bool):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' must be a boolean",
            )
        return val

    if ftype == "select":
        options = fdef.get("options") or []
        if not isinstance(val, str) or val not in options:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' must be one of the allowed options",
            )
        return val

    if ftype == "date":
        if not isinstance(val, str):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' must be a YYYY-MM-DD date string",
            )
        cleaned = val.strip()
        if not DATE_PATTERN.fullmatch(cleaned):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' must be in YYYY-MM-DD format",
            )
        try:
            date.fromisoformat(cleaned)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' is not a valid calendar date",
            ) from exc
        return cleaned

    if ftype in ("text", "textarea"):
        if not isinstance(val, str):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' must be a string",
            )
        cleaned = val.strip()
        if len(cleaned) > MAX_TEXT_LENGTH:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_id}' exceeds maximum length of {MAX_TEXT_LENGTH} characters",
            )
        return cleaned

    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail=f"Unsupported field type '{ftype}' for '{field_id}'",
    )


def _validate_and_normalize_answers(
    answers_json: str, fields_schema: list[dict]
) -> dict:
    """Parse answers_json and validate every field against form.fields_schema."""
    try:
        raw_answers = json.loads(answers_json, parse_constant=_reject_non_finite_json)
    except (json.JSONDecodeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="answers_json must be a valid JSON object",
        ) from exc

    if not isinstance(raw_answers, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="answers_json must be a JSON object",
        )

    non_file_fields = {f["id"]: f for f in fields_schema if f.get("type") != "file"}
    file_fields = {f["id"]: f for f in fields_schema if f.get("type") == "file"}

    for key in raw_answers:
        if key in file_fields:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File field '{key}' cannot be submitted in answers_json",
            )
        if key not in non_file_fields:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unknown field '{key}' in answers_json",
            )

    validated_answers: dict = {}
    for field_id, fdef in non_file_fields.items():
        required = bool(fdef.get("required", True))
        if field_id not in raw_answers:
            if required:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Missing required field '{field_id}'",
                )
            continue

        val = raw_answers[field_id]
        is_missing = val is None or (isinstance(val, str) and not val.strip())
        if is_missing:
            if required:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Missing required field '{field_id}'",
                )
            continue

        validated_answers[field_id] = _validate_field_value(field_id, fdef, val)

    return validated_answers


def _sanitize_filename(name: str | None) -> str:
    """Sanitize uploaded filename while preserving safe extension characters."""
    base = Path(name or "document").name
    cleaned = FILENAME_BAD_CHARS.sub("_", base).strip(" .")
    if not cleaned:
        return "document"
    return cleaned[:200]


def _validate_and_read_files(
    file_field_ids: list[str],
    files: list[UploadFile],
    fields_schema: list[dict],
    existing_file_field_ids: set[str] | None = None,
) -> list[tuple[str, str, str, bytes]]:
    """Validate uploaded file pairings, requirements, sizes, and MIME types in memory."""
    if len(files) != len(file_field_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Number of files must match file_field_ids",
        )

    file_fields = {f["id"]: f for f in fields_schema if f.get("type") == "file"}
    seen_ids: set[str] = set()
    for fid in file_field_ids:
        if fid in seen_ids:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Duplicate file field '{fid}'",
            )
        if fid not in file_fields:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid or non-file field '{fid}'",
            )
        seen_ids.add(fid)

    satisfied_ids = seen_ids | (existing_file_field_ids or set())
    for fid, fdef in file_fields.items():
        if bool(fdef.get("required", True)) and fid not in satisfied_ids:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Missing required file for field '{fid}'",
            )

    prepared: list[tuple[str, str, str, bytes]] = []
    for fid, upload in zip(file_field_ids, files, strict=True):
        raw_bytes = upload.file.read(settings.MAX_FILE_SIZE_BYTES + 1)
        detected_mime = validate_uploaded_bytes(raw_bytes)
        safe_name = _sanitize_filename(upload.filename)
        prepared.append((fid, safe_name, detected_mime, raw_bytes))

    return prepared


def _add_encrypted_documents(
    db: Session,
    application_id: int,
    prepared_files: list[tuple[str, str, str, bytes]],
    written_files: list[str],
    existing_by_field: dict[str, Document] | None = None,
    replaced_files: list[str] | None = None,
) -> None:
    """Encrypt uploads and persist Document rows, replacing existing fields if provided."""
    for fid, safe_filename, detected_mime, raw_bytes in prepared_files:
        stored_uuid_name, encrypted_dek, file_nonce = encrypt_and_save_file(raw_bytes)
        written_files.append(stored_uuid_name)
        if existing_by_field is not None and fid in existing_by_field:
            old_doc = existing_by_field[fid]
            if replaced_files is not None:
                replaced_files.append(old_doc.stored_uuid_name)
            db.delete(old_doc)
            db.flush()
        db.add(
            Document(
                application_id=application_id,
                field_id=fid,
                original_filename=safe_filename,
                stored_uuid_name=stored_uuid_name,
                mime_type=detected_mime,
                encrypted_dek=encrypted_dek,
                file_nonce=file_nonce,
                file_size=len(raw_bytes),
            )
        )


def _cleanup_files(stored_names: list[str]) -> None:
    """Best-effort cleanup of written encrypted files after a failed transaction."""
    upload_dir = settings.resolved_upload_dir
    for stored_name in stored_names:
        try:
            (upload_dir / Path(stored_name).name).unlink(missing_ok=True)
        except OSError:
            pass


def _require_office_id(current_user: User) -> int:
    """Ensure the authenticated OFFICE user is linked to an office."""
    if current_user.office_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User is not linked to an office",
        )
    return current_user.office_id


def _office_can_view_application(app_obj: Application, office_id: int) -> bool:
    """Check whether an office is the issuer, current stage, or past stage actor."""
    if app_obj.form.issued_by_office_id == office_id:
        return True
    if app_obj.current_office_id == office_id:
        return True
    return any(entry.stage_office_id == office_id for entry in app_obj.history)


def _resolve_stage_office_id(db: Session, node: WorkflowNode, student: User) -> int:
    """Resolve the target Office.id for static OFFICE or dynamic STUDENT_DEPARTMENT nodes."""
    if node.node_type == "OFFICE":
        if node.office_id is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Workflow stage is missing an assigned office",
            )
        return node.office_id
    if node.node_type == "STUDENT_DEPARTMENT":
        if student.department_id is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Student department is missing or inactive for dynamic routing",
            )
        active_dept_id = db.scalar(
            select(Office.id).where(
                Office.id == student.department_id,
                Office.office_type == "DEPARTMENT",
                Office.is_active.is_(True),
            )
        )
        if active_dept_id is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Student department is missing or inactive for dynamic routing",
            )
        return student.department_id
    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail="Invalid workflow target node",
    )


def _build_routing_context(answers: dict, student: User) -> dict:
    """Copy answers and inject authoritative student metadata for DAG routing."""
    context = dict(answers)
    if student.academic_year is not None:
        context["student.academic_year"] = student.academic_year
    if student.department_id is not None:
        context["student.department_id"] = student.department_id
    return context


def _resolve_next_workflow_node(
    db: Session,
    form_id: int,
    current_node_id: int,
    routing_context: dict,
) -> WorkflowNode:
    """Resolve and fetch the next WorkflowNode from outgoing edges of current_node_id."""
    outgoing_edges = list(
        db.scalars(
            select(WorkflowEdge)
            .where(
                WorkflowEdge.form_id == form_id,
                WorkflowEdge.source_node_id == current_node_id,
            )
            .order_by(WorkflowEdge.priority.asc(), WorkflowEdge.id.asc())
        ).all()
    )
    edge_dicts = [
        {
            "source_node_id": edge.source_node_id,
            "target_node_id": edge.target_node_id,
            "priority": edge.priority,
            "condition": edge.condition,
        }
        for edge in outgoing_edges
    ]
    try:
        next_node_id = resolve_next_node_id(
            current_node_id, edge_dicts, routing_context
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc

    next_node = db.get(WorkflowNode, next_node_id)
    if next_node is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Resolved workflow node not found",
        )
    return next_node


def _summary_load_options():
    """Return eager-load options for zero-N+1 ApplicationSummaryResponse serialization."""
    return (
        joinedload(Application.form),
        joinedload(Application.student),
        joinedload(Application.current_office),
    )


def _load_application_detail(db: Session, application_id: int) -> Application | None:
    """Load an Application with all relations needed for zero-N+1 detail serialization."""
    stmt = (
        select(Application)
        .options(
            *_summary_load_options(),
            selectinload(Application.documents),
            selectinload(Application.history).joinedload(ApplicationHistory.actor),
            selectinload(Application.history).joinedload(
                ApplicationHistory.stage_office
            ),
        )
        .where(Application.id == application_id)
    )
    return db.scalar(stmt)


def _build_summary_kwargs(app_obj: Application) -> dict:
    current_office = app_obj.current_office
    return {
        "id": app_obj.id,
        "form_id": app_obj.form_id,
        "form_title": app_obj.form.title,
        "student_id": app_obj.student_id,
        "student_roll_number": app_obj.student.roll_number,
        "student_name": app_obj.student.full_name,
        "status": app_obj.status,
        "current_node_id": app_obj.current_node_id,
        "current_office_id": app_obj.current_office_id,
        "current_office_name": (
            current_office.name if current_office is not None else None
        ),
        "submitted_at": app_obj.submitted_at,
        "completed_at": app_obj.completed_at,
    }


def _serialize_application_summary(app_obj: Application) -> ApplicationSummaryResponse:
    """Serialize a loaded Application into ApplicationSummaryResponse without extra queries."""
    return ApplicationSummaryResponse(**_build_summary_kwargs(app_obj))


def _serialize_application_detail(app_obj: Application) -> ApplicationDetailResponse:
    """Serialize a loaded Application into ApplicationDetailResponse without extra queries."""
    sorted_docs = sorted(app_obj.documents, key=lambda doc: doc.id)
    sorted_history = sorted(
        app_obj.history, key=lambda entry: (entry.timestamp, entry.id)
    )
    return ApplicationDetailResponse(
        **_build_summary_kwargs(app_obj),
        fields_schema=app_obj.form.fields_schema or [],
        answers=app_obj.answers or {},
        documents=[
            DocumentMetadataResponse.model_validate(doc) for doc in sorted_docs
        ],
        history=[
            ApplicationHistoryResponse(
                id=entry.id,
                actor_user_id=entry.actor_user_id,
                actor_name=entry.actor.full_name,
                stage_office_id=entry.stage_office_id,
                stage_office_name=(
                    entry.stage_office.name
                    if entry.stage_office is not None
                    else None
                ),
                action=entry.action,
                comment=entry.comment,
                timestamp=entry.timestamp,
            )
            for entry in sorted_history
        ],
    )


@router.post(
    "/student/forms/{form_id}/submit",
    status_code=status.HTTP_201_CREATED,
    response_model=ApplicationDetailResponse,
    tags=["student-applications"],
)
def submit_student_form(
    form_id: int,
    answers_json: str = FormField(...),
    file_field_ids: list[str] = FormField(default=[]),
    files: list[UploadFile] = File(default=[]),
    current_user: User = Depends(require_roles("STUDENT")),
    db: Session = Depends(get_db),
):
    """Validate answers and uploads, route initial DAG stage, encrypt files, and persist application."""
    form = db.scalar(
        select(Form)
        .join(Office, Form.issued_by_office_id == Office.id)
        .where(
            Form.id == form_id,
            Form.is_published.is_(True),
            Office.is_active.is_(True),
        )
    )
    if form is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Form not found",
        )

    if form.target_departments and current_user.department_id not in form.target_departments:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not eligible to submit this form",
        )
    if form.target_years and current_user.academic_year not in form.target_years:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not eligible to submit this form",
        )
    if form.is_closed:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Form is closed for new submissions",
        )

    fields_schema = form.fields_schema or []
    validated_answers = _validate_and_normalize_answers(answers_json, fields_schema)
    prepared_files = _validate_and_read_files(file_field_ids, files, fields_schema)

    start_nodes = list(
        db.scalars(
            select(WorkflowNode).where(
                WorkflowNode.form_id == form.id,
                WorkflowNode.node_type == "START",
            )
        ).all()
    )
    if len(start_nodes) != 1:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Form workflow is missing a valid START node",
        )
    start_node = start_nodes[0]

    routing_context = _build_routing_context(validated_answers, current_user)
    next_node = _resolve_next_workflow_node(
        db, form.id, start_node.id, routing_context
    )

    now = utcnow()
    if next_node.node_type == "END":
        app_status = "APPROVED"
        current_node_id = None
        current_office_id = None
        completed_at = now
    elif next_node.node_type in ("OFFICE", "STUDENT_DEPARTMENT"):
        current_office_id = _resolve_stage_office_id(db, next_node, current_user)
        app_status = "IN_PROGRESS"
        current_node_id = next_node.id
        completed_at = None
    else:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Invalid workflow target node",
        )

    written_files: list[str] = []
    try:
        application = Application(
            form_id=form.id,
            student_id=current_user.id,
            answers=validated_answers,
            status=app_status,
            current_node_id=current_node_id,
            current_office_id=current_office_id,
            submitted_at=now,
            completed_at=completed_at,
        )
        db.add(application)
        db.flush()
        application_id = application.id

        _add_encrypted_documents(db, application_id, prepared_files, written_files)

        db.add(
            ApplicationHistory(
                application_id=application_id,
                actor_user_id=current_user.id,
                stage_office_id=None,
                action="SUBMITTED",
                comment=None,
                timestamp=now,
            )
        )
        db.commit()
    except Exception:
        db.rollback()
        _cleanup_files(written_files)
        raise

    loaded = _load_application_detail(db, application_id)
    if loaded is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to load submitted application",
        )
    return _serialize_application_detail(loaded)


def _fetch_application_summaries(
    db: Session,
    response: Response,
    *base_filters,
    order_by: tuple,
    app_status: ApplicationStatus | None = None,
    form_id: int | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[ApplicationSummaryResponse]:
    """Query and serialize ApplicationSummaryResponse rows without N+1 queries and set X-Total-Count."""
    filters = list(base_filters)
    if app_status is not None:
        filters.append(Application.status == app_status)
    if form_id is not None:
        filters.append(Application.form_id == form_id)

    total = (
        db.scalar(select(func.count(func.distinct(Application.id))).where(*filters))
        or 0
    )
    response.headers["X-Total-Count"] = str(total)

    stmt = (
        select(Application)
        .options(*_summary_load_options())
        .where(*filters)
        .order_by(*order_by)
        .offset(offset)
        .limit(limit)
    )
    apps = db.scalars(stmt).all()
    return [_serialize_application_summary(app_obj) for app_obj in apps]


@router.get(
    "/student/applications",
    response_model=list[ApplicationSummaryResponse],
    tags=["student-applications"],
)
def list_student_applications(
    response: Response,
    app_status: ApplicationStatus | None = Query(default=None, alias="status"),
    form_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_roles("STUDENT")),
    db: Session = Depends(get_db),
):
    """List the current student's applications ordered newest-first."""
    return _fetch_application_summaries(
        db,
        response,
        Application.student_id == current_user.id,
        order_by=(Application.submitted_at.desc(), Application.id.desc()),
        app_status=app_status,
        form_id=form_id,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/student/applications/{application_id}",
    response_model=ApplicationDetailResponse,
    tags=["student-applications"],
)
def get_student_application(
    application_id: int,
    current_user: User = Depends(require_roles("STUDENT")),
    db: Session = Depends(get_db),
):
    """Return full details, schema, documents metadata, and history for a student's application."""
    app_obj = _load_application_detail(db, application_id)
    if app_obj is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found",
        )
    if app_obj.student_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to view this application",
        )
    return _serialize_application_detail(app_obj)


@router.post(
    "/student/applications/{application_id}/resubmit",
    response_model=ApplicationDetailResponse,
    tags=["student-applications"],
)
def resubmit_student_application(
    application_id: int,
    answers_json: str = FormField(...),
    file_field_ids: list[str] = FormField(default=[]),
    files: list[UploadFile] = File(default=[]),
    comment: str | None = FormField(default=None),
    current_user: User = Depends(require_roles("STUDENT")),
    db: Session = Depends(get_db),
):
    """Update answers and/or documents and resubmit a CORRECTION_REQUIRED application."""
    cleaned_comment: str | None = None
    if comment is not None:
        stripped_comment = comment.strip()
        if stripped_comment:
            if len(stripped_comment) > 2000:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="Comment must be at most 2000 characters",
                )
            cleaned_comment = stripped_comment

    app_obj = db.scalar(
        select(Application).where(Application.id == application_id).with_for_update()
    )
    if app_obj is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found",
        )
    if app_obj.student_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to resubmit this application",
        )
    if app_obj.status != "CORRECTION_REQUIRED":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Application does not require correction",
        )
    if app_obj.current_node_id is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Application has no assigned review stage",
        )

    form = db.get(Form, app_obj.form_id)
    if form is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Application form not found",
        )
    fields_schema = form.fields_schema or []

    existing_docs = list(
        db.scalars(
            select(Document).where(Document.application_id == app_obj.id)
        ).all()
    )
    existing_by_field = {doc.field_id: doc for doc in existing_docs}

    validated_answers = _validate_and_normalize_answers(answers_json, fields_schema)
    prepared_files = _validate_and_read_files(
        file_field_ids,
        files,
        fields_schema,
        existing_file_field_ids=set(existing_by_field.keys()),
    )

    now = utcnow()
    app_id = app_obj.id
    written_files: list[str] = []
    replaced_files: list[str] = []
    try:
        _add_encrypted_documents(
            db,
            app_id,
            prepared_files,
            written_files,
            existing_by_field=existing_by_field,
            replaced_files=replaced_files,
        )

        app_obj.answers = validated_answers
        app_obj.status = "IN_PROGRESS"
        app_obj.completed_at = None

        db.add(
            ApplicationHistory(
                application_id=app_id,
                actor_user_id=current_user.id,
                stage_office_id=None,
                action="RESUBMITTED",
                comment=cleaned_comment,
                timestamp=now,
            )
        )

        db.commit()
        db.expire(app_obj)
    except Exception:
        db.rollback()
        _cleanup_files(written_files)
        raise

    _cleanup_files(replaced_files)

    loaded = _load_application_detail(db, app_id)
    if loaded is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to load resubmitted application",
        )
    return _serialize_application_detail(loaded)


@router.get(
    "/office/inbox",
    response_model=list[ApplicationSummaryResponse],
    tags=["office-applications"],
)
def list_office_inbox(
    response: Response,
    form_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    """List IN_PROGRESS applications currently awaiting action at the office in FIFO order."""
    office_id = _require_office_id(current_user)
    return _fetch_application_summaries(
        db,
        response,
        Application.status == "IN_PROGRESS",
        Application.current_office_id == office_id,
        order_by=(Application.submitted_at.asc(), Application.id.asc()),
        form_id=form_id,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/office/applications",
    response_model=list[ApplicationSummaryResponse],
    tags=["office-applications"],
)
def list_office_applications(
    response: Response,
    app_status: ApplicationStatus | None = Query(default=None, alias="status"),
    form_id: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    """List all applications visible to the office (issuer, current stage, or past stage) newest-first."""
    office_id = _require_office_id(current_user)
    return _fetch_application_summaries(
        db,
        response,
        or_(
            Application.form.has(Form.issued_by_office_id == office_id),
            Application.current_office_id == office_id,
            Application.history.any(ApplicationHistory.stage_office_id == office_id),
        ),
        order_by=(Application.submitted_at.desc(), Application.id.desc()),
        app_status=app_status,
        form_id=form_id,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/office/applications/{application_id}",
    response_model=ApplicationDetailResponse,
    tags=["office-applications"],
)
def get_office_application(
    application_id: int,
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    """Return full details for an application if the office is issuer, current stage, or past stage."""
    office_id = _require_office_id(current_user)
    app_obj = _load_application_detail(db, application_id)
    if app_obj is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found",
        )
    if not _office_can_view_application(app_obj, office_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to view this application",
        )
    return _serialize_application_detail(app_obj)


@router.post(
    "/office/applications/{application_id}/action",
    response_model=ApplicationDetailResponse,
    tags=["office-applications"],
)
def act_on_office_application(
    application_id: int,
    payload: OfficeActionRequest,
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    """Apply an APPROVE, REJECT, or REQUEST_CORRECTION decision on an assigned application."""
    office_id = _require_office_id(current_user)

    app_obj = db.scalar(
        select(Application).where(Application.id == application_id).with_for_update()
    )
    if app_obj is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found",
        )

    if app_obj.status == "IN_PROGRESS":
        if app_obj.current_office_id != office_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This application is not currently assigned to your office",
            )
    elif app_obj.status == "CORRECTION_REQUIRED":
        if app_obj.current_office_id == office_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Application is currently awaiting student correction",
            )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This application is not currently assigned to your office",
        )
    else:
        is_issuer = (
            db.scalar(
                select(Form.id).where(
                    Form.id == app_obj.form_id,
                    Form.issued_by_office_id == office_id,
                )
            )
            is not None
        )
        has_history = (
            db.scalar(
                select(ApplicationHistory.id)
                .where(
                    ApplicationHistory.application_id == app_obj.id,
                    ApplicationHistory.stage_office_id == office_id,
                )
                .limit(1)
            )
            is not None
        )
        if is_issuer or has_history:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Application has already been finalized",
            )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to act on this application",
        )

    now = utcnow()
    if payload.action == "APPROVE":
        if app_obj.current_node_id is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Application has no assigned workflow node",
            )
        student = db.get(User, app_obj.student_id)
        if student is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Application student not found",
            )
        routing_context = _build_routing_context(app_obj.answers or {}, student)
        next_node = _resolve_next_workflow_node(
            db, app_obj.form_id, app_obj.current_node_id, routing_context
        )
        if next_node.node_type == "END":
            app_obj.status = "APPROVED"
            app_obj.current_node_id = None
            app_obj.current_office_id = None
            app_obj.completed_at = now
        elif next_node.node_type in ("OFFICE", "STUDENT_DEPARTMENT"):
            target_office_id = _resolve_stage_office_id(db, next_node, student)
            app_obj.status = "IN_PROGRESS"
            app_obj.current_node_id = next_node.id
            app_obj.current_office_id = target_office_id
            app_obj.completed_at = None
        else:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Invalid workflow target node",
            )
        history_action = "APPROVED"
    elif payload.action == "REJECT":
        app_obj.status = "REJECTED"
        app_obj.current_node_id = None
        app_obj.current_office_id = None
        app_obj.completed_at = now
        history_action = "REJECTED"
    else:
        app_obj.status = "CORRECTION_REQUIRED"
        app_obj.completed_at = None
        history_action = "CORRECTION_REQUESTED"

    db.add(
        ApplicationHistory(
            application_id=app_obj.id,
            actor_user_id=current_user.id,
            stage_office_id=office_id,
            action=history_action,
            comment=payload.comment,
            timestamp=now,
        )
    )

    app_id = app_obj.id
    db.commit()
    db.expire(app_obj)

    loaded = _load_application_detail(db, app_id)
    if loaded is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to load updated application",
        )
    return _serialize_application_detail(loaded)


def _build_content_disposition(filename: str, *, inline: bool) -> str:
    """Build a hardened RFC 6266 Content-Disposition header with ASCII and UTF-8 filenames."""
    base = Path(filename.replace("\\", "/")).name
    cleaned = "".join(c for c in base if ord(c) >= 32 and ord(c) != 127)
    safe_name = cleaned.replace('"', "_").replace("\\", "_").strip()
    if safe_name in ("", ".", ".."):
        safe_name = "document"

    ascii_name = "".join("_" if ord(c) >= 128 else c for c in safe_name)
    if not ascii_name.strip("_ ."):
        ascii_name = "document"

    encoded_name = urllib.parse.quote(safe_name, safe="")
    disposition = "inline" if inline else "attachment"
    return f'{disposition}; filename="{ascii_name}"; filename*=UTF-8\'\'{encoded_name}'


@router.get(
    "/documents/{document_id}/download",
    response_class=Response,
    tags=["documents"],
    responses={
        200: {
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"}
                }
            },
            "description": "Decrypted document binary payload",
        }
    },
)
def download_document(
    document_id: int,
    inline: bool = Query(default=False),
    current_user: User = Depends(require_roles("STUDENT", "OFFICE", "ADMIN")),
    db: Session = Depends(get_db),
):
    """Authorize caller, decrypt an uploaded document on demand, and stream with security headers."""
    office_id: int | None = None
    if current_user.role == "OFFICE":
        office_id = _require_office_id(current_user)

    load_options = [joinedload(Document.application)]
    if current_user.role == "OFFICE":
        load_options.extend(
            [
                joinedload(Document.application).joinedload(Application.form),
                joinedload(Document.application).joinedload(Application.current_office),
                joinedload(Document.application).selectinload(Application.history),
            ]
        )

    doc = db.scalar(
        select(Document).options(*load_options).where(Document.id == document_id)
    )
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found",
        )

    if current_user.role == "STUDENT":
        if doc.application.student_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to access this document",
            )
    elif current_user.role == "OFFICE":
        assert office_id is not None
        if not _office_can_view_application(doc.application, office_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to access this document",
            )

    try:
        plaintext = decrypt_stored_file(
            doc.stored_uuid_name,
            doc.encrypted_dek,
            doc.file_nonce,
        )
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored document file is unavailable",
        ) from exc
    except (InvalidTag, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Document decryption failed",
        ) from exc

    use_inline = inline and (doc.mime_type in INLINE_PREVIEW_MIME_TYPES)
    return Response(
        content=plaintext,
        media_type=doc.mime_type,
        headers={
            "Content-Disposition": _build_content_disposition(
                doc.original_filename, inline=use_inline
            ),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get(
    "/admin/applications",
    response_model=list[ApplicationSummaryResponse],
    tags=["admin"],
)
def list_admin_applications(
    response: Response,
    app_status: ApplicationStatus | None = Query(default=None, alias="status"),
    form_id: int | None = Query(default=None, ge=1),
    office_id: int | None = Query(default=None, ge=1),
    student_id: int | None = Query(default=None, ge=1),
    search: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """List all applications across the university with optional audit filters, newest-first."""
    filters = []
    if office_id is not None:
        filters.append(
            or_(
                exists().where(
                    Form.id == Application.form_id,
                    Form.issued_by_office_id == office_id,
                ),
                Application.current_office_id == office_id,
                exists().where(
                    ApplicationHistory.application_id == Application.id,
                    ApplicationHistory.stage_office_id == office_id,
                ),
            )
        )
    if student_id is not None:
        filters.append(Application.student_id == student_id)
    pattern = build_ilike_pattern(search)
    if pattern is not None:
        filters.append(
            or_(
                exists().where(
                    User.id == Application.student_id,
                    or_(
                        User.full_name.ilike(pattern, escape="\\"),
                        User.roll_number.ilike(pattern, escape="\\"),
                        User.email.ilike(pattern, escape="\\"),
                    ),
                ),
                exists().where(
                    Form.id == Application.form_id,
                    Form.title.ilike(pattern, escape="\\"),
                ),
            )
        )

    return _fetch_application_summaries(
        db,
        response,
        *filters,
        order_by=(Application.submitted_at.desc(), Application.id.desc()),
        app_status=app_status,
        form_id=form_id,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/admin/applications/{application_id}",
    response_model=ApplicationDetailResponse,
    tags=["admin"],
)
def get_admin_application(
    application_id: int,
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Return full application details, documents metadata, and audit history for admins."""
    app_obj = _load_application_detail(db, application_id)
    if app_obj is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Application not found",
        )
    return _serialize_application_detail(app_obj)
