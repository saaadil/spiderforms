from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import require_roles
from app.dag import validate_workflow_dag
from app.database import get_db
from app.models import Form, Office, User, WorkflowEdge, WorkflowNode
from app.schemas import (
    FormDetailResponse,
    FormFieldSchema,
    FormStatusUpdateRequest,
    FormSummaryResponse,
    FormUpsertRequest,
    OfficeDropdownResponse,
    StudentFormDetailResponse,
    StudentFormSummaryResponse,
    WorkflowEdgeResponse,
    WorkflowNodeResponse,
    WorkflowSaveRequest,
)

router = APIRouter(prefix="/api")

RESERVED_CONTEXT_FIELD_TYPES: dict[str, str] = {
    "student.academic_year": "number",
    "student.department_id": "number",
}


def _require_office_id(user: User) -> int:
    if user.office_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Office account is not linked to an office",
        )
    return user.office_id


def _get_owned_form(
    db: Session,
    form_id: int,
    office_id: int,
    *,
    for_update: bool = False,
) -> Form:
    query = db.query(Form).filter(Form.id == form_id)
    if for_update:
        query = query.with_for_update()
    form = query.first()
    if not form:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Form not found")
    if form.issued_by_office_id != office_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to access this form",
        )
    return form


def _validate_target_departments(db: Session, target_departments: list[int] | None) -> None:
    if not target_departments:
        return
    rows = (
        db.query(Office.id)
        .filter(
            Office.id.in_(target_departments),
            Office.office_type == "DEPARTMENT",
            Office.is_active.is_(True),
        )
        .all()
    )
    found_ids = {row[0] for row in rows}
    missing = sorted(set(target_departments) - found_ids)
    if missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid or inactive department IDs in target_departments: {missing}",
        )


def _validate_active_offices(db: Session, office_ids: set[int]) -> None:
    if not office_ids:
        return
    rows = (
        db.query(Office.id)
        .filter(Office.id.in_(office_ids), Office.is_active.is_(True))
        .all()
    )
    found_ids = {row[0] for row in rows}
    missing = sorted(office_ids - found_ids)
    if missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Workflow references invalid or inactive office IDs: {missing}",
        )


def _is_numeric_scalar(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _validate_conditions_against_schema(
    conditions: list[dict | None],
    fields_schema: list[dict],
) -> None:
    field_map = {f["id"]: f for f in fields_schema}

    leaf_conditions: list[dict] = []
    for cond in conditions:
        if cond is None:
            continue
        if "rules" in cond:
            rules = cond.get("rules")
            if not isinstance(rules, list) or len(rules) == 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Compound condition must define at least one rule",
                )
            leaf_conditions.extend(rules)
        else:
            leaf_conditions.append(cond)

    for cond in leaf_conditions:

        field_key = cond["field"]
        op = cond["op"]
        val = cond["value"]
        values = val if isinstance(val, list) else [val]

        if field_key in RESERVED_CONTEXT_FIELD_TYPES:
            field_type = RESERVED_CONTEXT_FIELD_TYPES[field_key]
            select_options: set[str] | None = None
        elif field_key in field_map:
            field_type = field_map[field_key]["type"]
            opts = field_map[field_key].get("options")
            select_options = set(opts) if opts else None
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Workflow condition references unknown field '{field_key}'",
            )

        if field_type == "file":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Workflow condition cannot branch on file field '{field_key}'",
            )

        if op in {">", ">=", "<", "<="} and field_type != "number":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Numeric operator '{op}' is only allowed on numeric fields (field '{field_key}' is '{field_type}')",
            )

        if field_type == "number":
            if not all(_is_numeric_scalar(item) for item in values):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Condition on numeric field '{field_key}' requires numeric value(s)",
                )
        elif field_type == "checkbox":
            if not all(isinstance(item, bool) for item in values):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Condition on checkbox field '{field_key}' requires boolean value(s)",
                )
        elif field_type == "select":
            if not all(isinstance(item, str) for item in values):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Condition on select field '{field_key}' requires string value(s)",
                )
            if select_options is not None and not all(item in select_options for item in values):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Condition value for select field '{field_key}' must match defined options",
                )
        else:
            if not all(isinstance(item, str) for item in values):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Condition on {field_type} field '{field_key}' requires string value(s)",
                )


def _build_form_detail(db: Session, form: Form) -> FormDetailResponse:
    issuer = db.get(Office, form.issued_by_office_id)
    node_rows = (
        db.query(WorkflowNode, Office.name)
        .outerjoin(Office, WorkflowNode.office_id == Office.id)
        .filter(WorkflowNode.form_id == form.id)
        .order_by(WorkflowNode.id.asc())
        .all()
    )
    edge_rows = (
        db.query(WorkflowEdge)
        .filter(WorkflowEdge.form_id == form.id)
        .order_by(
            WorkflowEdge.source_node_id.asc(),
            WorkflowEdge.priority.asc(),
            WorkflowEdge.id.asc(),
        )
        .all()
    )

    return FormDetailResponse(
        id=form.id,
        title=form.title,
        description=form.description,
        issued_by_office_id=form.issued_by_office_id,
        issued_by_office_name=issuer.name if issuer else "",
        fields_schema=[FormFieldSchema.model_validate(f) for f in (form.fields_schema or [])],
        target_departments=form.target_departments,
        target_years=form.target_years,
        is_published=form.is_published,
        is_closed=form.is_closed,
        created_at=form.created_at,
        nodes=[
            WorkflowNodeResponse(
                id=node.id,
                office_id=node.office_id,
                office_name=office_name,
                node_type=node.node_type,
                pos_x=node.pos_x,
                pos_y=node.pos_y,
            )
            for node, office_name in node_rows
        ],
        edges=[WorkflowEdgeResponse.model_validate(edge) for edge in edge_rows],
    )


def _is_student_eligible(form: Form, student: User) -> bool:
    if form.target_departments and student.department_id not in form.target_departments:
        return False
    if form.target_years and student.academic_year not in form.target_years:
        return False
    return True


# --- Office Form Builder & DAG Endpoints ---


@router.get(
    "/forms/offices",
    response_model=list[OfficeDropdownResponse],
    tags=["forms"],
)
def list_active_offices_for_workflow(
    _: User = Depends(require_roles("OFFICE", "ADMIN")),
    db: Session = Depends(get_db),
):
    return (
        db.query(Office)
        .filter(Office.is_active.is_(True))
        .order_by(Office.office_type.asc(), Office.name.asc())
        .all()
    )


@router.post(
    "/forms",
    response_model=FormDetailResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["forms"],
)
def create_form(
    payload: FormUpsertRequest,
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    office_id = _require_office_id(current_user)
    _validate_target_departments(db, payload.target_departments)

    form = Form(
        title=payload.title,
        description=payload.description,
        issued_by_office_id=office_id,
        fields_schema=[field.model_dump() for field in payload.fields_schema],
        target_departments=payload.target_departments,
        target_years=payload.target_years,
        is_published=False,
        is_closed=False,
    )
    db.add(form)
    db.commit()
    db.refresh(form)
    return _build_form_detail(db, form)


@router.get(
    "/forms",
    response_model=list[FormSummaryResponse],
    tags=["forms"],
)
def list_office_forms(
    office_id: int | None = Query(default=None, ge=1),
    is_published: bool | None = Query(default=None),
    is_closed: bool | None = Query(default=None),
    current_user: User = Depends(require_roles("OFFICE", "ADMIN")),
    db: Session = Depends(get_db),
):
    """List forms scoped to the caller's office, or across all offices for admins."""
    if current_user.role == "OFFICE":
        user_office_id = _require_office_id(current_user)
        if office_id is not None and office_id != user_office_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to access forms for another office",
            )
        target_office_id = user_office_id
    else:
        target_office_id = office_id

    stmt = select(Form)
    if target_office_id is not None:
        stmt = stmt.where(Form.issued_by_office_id == target_office_id)
    if is_published is not None:
        stmt = stmt.where(Form.is_published.is_(is_published))
    if is_closed is not None:
        stmt = stmt.where(Form.is_closed.is_(is_closed))

    forms = db.scalars(stmt.order_by(Form.created_at.desc(), Form.id.desc())).all()

    return [
        FormSummaryResponse(
            id=f.id,
            title=f.title,
            description=f.description,
            issued_by_office_id=f.issued_by_office_id,
            target_departments=f.target_departments,
            target_years=f.target_years,
            is_published=f.is_published,
            is_closed=f.is_closed,
            field_count=len(f.fields_schema or []),
            created_at=f.created_at,
        )
        for f in forms
    ]


@router.get(
    "/forms/{form_id}",
    response_model=FormDetailResponse,
    tags=["forms"],
)
def get_office_form(
    form_id: int,
    current_user: User = Depends(require_roles("OFFICE", "ADMIN")),
    db: Session = Depends(get_db),
):
    """Get form definition and workflow details for issuing office or admin."""
    if current_user.role == "OFFICE":
        office_id = _require_office_id(current_user)
        form = _get_owned_form(db, form_id, office_id)
    else:
        form = db.get(Form, form_id)
        if not form:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Form not found"
            )
    return _build_form_detail(db, form)


@router.put(
    "/forms/{form_id}",
    response_model=FormDetailResponse,
    tags=["forms"],
)
def update_draft_form(
    form_id: int,
    payload: FormUpsertRequest,
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    office_id = _require_office_id(current_user)
    form = _get_owned_form(db, form_id, office_id, for_update=True)
    if form.is_published:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Published forms cannot be modified",
        )

    _validate_target_departments(db, payload.target_departments)

    form.title = payload.title
    form.description = payload.description
    form.fields_schema = [field.model_dump() for field in payload.fields_schema]
    form.target_departments = payload.target_departments
    form.target_years = payload.target_years

    db.commit()
    db.refresh(form)
    return _build_form_detail(db, form)


@router.delete(
    "/forms/{form_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["forms"],
)
def delete_draft_form(
    form_id: int,
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    office_id = _require_office_id(current_user)
    form = _get_owned_form(db, form_id, office_id, for_update=True)
    if form.is_published:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Published forms cannot be deleted",
        )

    try:
        db.query(WorkflowEdge).filter(WorkflowEdge.form_id == form.id).delete(
            synchronize_session=False
        )
        db.query(WorkflowNode).filter(WorkflowNode.form_id == form.id).delete(
            synchronize_session=False
        )
        db.query(Form).filter(Form.id == form.id).delete(synchronize_session=False)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/forms/{form_id}/workflow",
    response_model=FormDetailResponse,
    tags=["forms"],
)
def save_draft_workflow(
    form_id: int,
    payload: WorkflowSaveRequest,
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    office_id = _require_office_id(current_user)
    form = _get_owned_form(db, form_id, office_id, for_update=True)
    if form.is_published:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Published form workflows cannot be modified",
        )

    referenced_offices = {
        n.office_id for n in payload.nodes if n.node_type == "OFFICE" and n.office_id is not None
    }
    _validate_active_offices(db, referenced_offices)

    edge_conditions = [
        e.condition.model_dump() if e.condition is not None else None for e in payload.edges
    ]
    _validate_conditions_against_schema(edge_conditions, form.fields_schema or [])

    temp_nodes = [
        {
            "id": node.client_id,
            "node_type": node.node_type,
            "office_id": node.office_id,
        }
        for node in payload.nodes
    ]
    temp_edges = [
        {
            "source_node_id": edge.source_client_id,
            "target_node_id": edge.target_client_id,
            "priority": edge.priority,
            "condition": edge.condition.model_dump() if edge.condition is not None else None,
        }
        for edge in payload.edges
    ]

    try:
        validate_workflow_dag(temp_nodes, temp_edges)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    try:
        db.query(WorkflowEdge).filter(WorkflowEdge.form_id == form.id).delete(
            synchronize_session=False
        )
        db.query(WorkflowNode).filter(WorkflowNode.form_id == form.id).delete(
            synchronize_session=False
        )
        db.flush()

        node_pairs = [
            (
                node_in.client_id,
                WorkflowNode(
                    form_id=form.id,
                    office_id=node_in.office_id,
                    node_type=node_in.node_type,
                    pos_x=node_in.pos_x,
                    pos_y=node_in.pos_y,
                ),
            )
            for node_in in payload.nodes
        ]
        db.add_all([node for _, node in node_pairs])
        db.flush()
        db_node_map = {client_id: node.id for client_id, node in node_pairs}

        db.add_all(
            [
                WorkflowEdge(
                    form_id=form.id,
                    source_node_id=db_node_map[edge_in.source_client_id],
                    target_node_id=db_node_map[edge_in.target_client_id],
                    priority=edge_in.priority,
                    condition=(
                        edge_in.condition.model_dump() if edge_in.condition is not None else None
                    ),
                )
                for edge_in in payload.edges
            ]
        )

        db.commit()
    except Exception:
        db.rollback()
        raise

    db.refresh(form)
    return _build_form_detail(db, form)


@router.post(
    "/forms/{form_id}/publish",
    response_model=FormDetailResponse,
    tags=["forms"],
)
def publish_form(
    form_id: int,
    current_user: User = Depends(require_roles("OFFICE")),
    db: Session = Depends(get_db),
):
    office_id = _require_office_id(current_user)
    form = _get_owned_form(db, form_id, office_id, for_update=True)
    if form.is_published:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Form is already published",
        )

    if not form.fields_schema:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Form must contain at least one field before publishing",
        )

    _validate_target_departments(db, form.target_departments)

    nodes = db.query(WorkflowNode).filter(WorkflowNode.form_id == form.id).all()
    edges = db.query(WorkflowEdge).filter(WorkflowEdge.form_id == form.id).all()
    if not nodes or not edges:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Form must define a valid approval workflow before publishing",
        )
    if not any(n.node_type in ("OFFICE", "STUDENT_DEPARTMENT") for n in nodes):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workflow must include at least one OFFICE or STUDENT_DEPARTMENT approval node",
        )

    referenced_offices = {
        n.office_id for n in nodes if n.node_type == "OFFICE" and n.office_id is not None
    }
    _validate_active_offices(db, referenced_offices)
    _validate_conditions_against_schema(
        [e.condition for e in edges],
        form.fields_schema or [],
    )

    dag_nodes = [
        {"id": n.id, "node_type": n.node_type, "office_id": n.office_id} for n in nodes
    ]
    dag_edges = [
        {
            "source_node_id": e.source_node_id,
            "target_node_id": e.target_node_id,
            "priority": e.priority,
            "condition": e.condition,
        }
        for e in edges
    ]
    try:
        validate_workflow_dag(dag_nodes, dag_edges)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    form.is_published = True
    db.commit()
    db.refresh(form)
    return _build_form_detail(db, form)


@router.patch(
    "/forms/{form_id}/status",
    response_model=FormDetailResponse,
    tags=["forms"],
)
def update_form_status(
    form_id: int,
    payload: FormStatusUpdateRequest,
    current_user: User = Depends(require_roles("OFFICE", "ADMIN")),
    db: Session = Depends(get_db),
):
    """Close or reopen a published form for new student submissions."""
    if current_user.role == "OFFICE":
        _require_office_id(current_user)

    form = db.scalar(select(Form).where(Form.id == form_id).with_for_update())
    if form is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Form not found",
        )

    if current_user.role == "OFFICE" and (
        current_user.office_id is None
        or form.issued_by_office_id != current_user.office_id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to modify this form",
        )

    if not form.is_published:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only published forms can be closed or reopened",
        )

    form.is_closed = payload.is_closed
    db.commit()
    db.refresh(form)
    return _build_form_detail(db, form)


# --- Student Eligible Form Endpoints ---


@router.get(
    "/student/forms",
    response_model=list[StudentFormSummaryResponse],
    tags=["student-forms"],
)
def list_eligible_student_forms(
    current_user: User = Depends(require_roles("STUDENT")),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(Form, Office.name)
        .join(Office, Form.issued_by_office_id == Office.id)
        .filter(
            Form.is_published.is_(True),
            Form.is_closed.is_(False),
            Office.is_active.is_(True),
        )
        .order_by(Form.created_at.desc(), Form.id.desc())
        .all()
    )

    return [
        StudentFormSummaryResponse(
            id=form.id,
            title=form.title,
            description=form.description,
            issued_by_office_id=form.issued_by_office_id,
            issued_by_office_name=office_name,
            target_departments=form.target_departments,
            target_years=form.target_years,
            created_at=form.created_at,
        )
        for form, office_name in rows
        if _is_student_eligible(form, current_user)
    ]


@router.get(
    "/student/forms/{form_id}",
    response_model=StudentFormDetailResponse,
    tags=["student-forms"],
)
def get_eligible_student_form(
    form_id: int,
    current_user: User = Depends(require_roles("STUDENT")),
    db: Session = Depends(get_db),
):
    row = (
        db.query(Form, Office.name)
        .join(Office, Form.issued_by_office_id == Office.id)
        .filter(
            Form.id == form_id,
            Form.is_published.is_(True),
            Form.is_closed.is_(False),
            Office.is_active.is_(True),
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Form not found")

    form, office_name = row
    if not _is_student_eligible(form, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not eligible to access this form",
        )

    return StudentFormDetailResponse(
        id=form.id,
        title=form.title,
        description=form.description,
        issued_by_office_id=form.issued_by_office_id,
        issued_by_office_name=office_name,
        target_departments=form.target_departments,
        target_years=form.target_years,
        created_at=form.created_at,
        fields_schema=[FormFieldSchema.model_validate(f) for f in (form.fields_schema or [])],
    )
