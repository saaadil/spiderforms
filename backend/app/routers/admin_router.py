from datetime import datetime, timedelta, timezone
from typing import Literal, cast

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import hash_password, require_roles
from app.database import get_db
from app.models import (
    Application,
    ApplicationHistory,
    Form,
    Office,
    User,
    WorkflowEdge,
    WorkflowNode,
)
from app.schemas import (
    AdminResetPasswordRequest,
    AdminStatsResponse,
    ApplicationTrendPoint,
    CreateOfficeRequest,
    FormCompletionStat,
    OfficeApplicationStat,
    OfficeStatusUpdateRequest,
    OfficeType,
    OfficeUserResponse,
    OfficeWithUserResponse,
    UserResponse,
    UserStatusUpdateRequest,
    build_ilike_pattern,
)

FINALIZED_STATUSES = ("APPROVED", "REJECTED")
OFFICE_REVIEW_ACTIONS = ("APPROVED", "REJECTED", "CORRECTION_REQUESTED")

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _lock_user_or_404(db: Session, user_id: int) -> User:
    """Acquire FOR UPDATE lock on a refreshed User row or raise 404."""
    user = db.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )
    return user


def _to_office_with_user(
    office: Office, office_user: User | None
) -> OfficeWithUserResponse:
    """Serialize an Office and its optional linked OFFICE user."""
    return OfficeWithUserResponse(
        id=office.id,
        name=office.name,
        office_type=office.office_type,
        is_active=office.is_active,
        created_at=office.created_at,
        office_user=(
            OfficeUserResponse.model_validate(office_user)
            if office_user is not None
            else None
        ),
    )


@router.get("/offices", response_model=list[OfficeWithUserResponse])
def list_offices(
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """List all offices with their linked office user via a single LEFT OUTER JOIN."""
    stmt = (
        select(Office, User)
        .outerjoin(User, User.office_id == Office.id)
        .order_by(Office.id.asc())
    )
    rows = db.execute(stmt).all()
    return [_to_office_with_user(office, office_user) for office, office_user in rows]


@router.post(
    "/offices",
    response_model=OfficeWithUserResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_office(
    payload: CreateOfficeRequest,
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Atomically create an office and its linked OFFICE user account."""
    if (
        db.scalar(select(Office).where(func.lower(Office.name) == payload.name.lower()))
        is not None
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Office name already exists",
        )
    if db.scalar(select(User).where(User.email == payload.email)) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already registered",
        )

    office = Office(
        name=payload.name,
        office_type=payload.office_type,
        is_active=True,
    )
    try:
        db.add(office)
        db.flush()

        office_user = User(
            email=payload.email,
            full_name=payload.full_name,
            password_hash=hash_password(payload.password),
            role="OFFICE",
            office_id=office.id,
            is_active=True,
        )
        db.add(office_user)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Office name or email already exists",
        ) from exc

    db.refresh(office)
    db.refresh(office_user)
    return _to_office_with_user(office, office_user)


@router.patch("/offices/{office_id}/status", response_model=OfficeWithUserResponse)
def update_office_status(
    office_id: int,
    payload: OfficeStatusUpdateRequest,
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Atomically activate or deactivate an office and its linked OFFICE user."""
    office = db.scalar(select(Office).where(Office.id == office_id).with_for_update())
    if office is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Office not found",
        )

    if not payload.is_active:
        published_ref = db.scalar(
            select(WorkflowNode.id)
            .join(Form, WorkflowNode.form_id == Form.id)
            .where(
                WorkflowNode.office_id == office.id,
                Form.is_published.is_(True),
            )
            .limit(1)
        )
        if published_ref is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot deactivate an office referenced by a published form workflow",
            )
        inflight_ref = db.scalar(
            select(Application.id)
            .where(
                Application.current_office_id == office.id,
                Application.status.in_(("IN_PROGRESS", "CORRECTION_REQUIRED")),
            )
            .limit(1)
        )
        if inflight_ref is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot deactivate an office with pending or in-flight applications",
            )

    office_user = db.scalar(
        select(User)
        .where(User.office_id == office.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )

    office.is_active = payload.is_active
    if office_user is not None and office_user.role == "OFFICE":
        office_user.is_active = payload.is_active
        if not payload.is_active:
            office_user.token_version += 1

    db.commit()
    db.refresh(office)
    if office_user is not None:
        db.refresh(office_user)
    return _to_office_with_user(office, office_user)


def _edge_condition_references_office(
    condition: dict | None, office_id: int
) -> bool:
    """Return True if a leaf or compound condition targets student.department_id for office_id."""
    if not isinstance(condition, dict):
        return False
    rules = condition.get("rules") if "rules" in condition else [condition]
    if not isinstance(rules, list):
        return False
    for rule in rules:
        if not isinstance(rule, dict):
            continue
        if rule.get("field") != "student.department_id":
            continue
        val = rule.get("value")
        if isinstance(val, list):
            if any(
                isinstance(item, int) and not isinstance(item, bool) and item == office_id
                for item in val
            ):
                return True
        elif isinstance(val, int) and not isinstance(val, bool) and val == office_id:
            return True
    return False


def _has_office_references(
    db: Session, office_id: int, office_user_ids: list[int]
) -> bool:
    """Return True if any student, form, workflow, application, or history row references this office."""
    if (
        db.scalar(select(User.id).where(User.department_id == office_id).limit(1))
        is not None
    ):
        return True
    if (
        db.scalar(select(Form.id).where(Form.issued_by_office_id == office_id).limit(1))
        is not None
    ):
        return True
    if (
        db.scalar(
            select(Form.id)
            .where(
                Form.target_departments.is_not(None),
                Form.target_departments.contains([office_id]),
            )
            .limit(1)
        )
        is not None
    ):
        return True
    if (
        db.scalar(
            select(WorkflowNode.id).where(WorkflowNode.office_id == office_id).limit(1)
        )
        is not None
    ):
        return True

    cond_edges = db.scalars(
        select(WorkflowEdge.condition).where(WorkflowEdge.condition.is_not(None))
    ).all()
    if any(_edge_condition_references_office(cond, office_id) for cond in cond_edges):
        return True

    if (
        db.scalar(
            select(Application.id)
            .where(Application.current_office_id == office_id)
            .limit(1)
        )
        is not None
    ):
        return True

    history_filters = [ApplicationHistory.stage_office_id == office_id]
    if office_user_ids:
        history_filters.append(ApplicationHistory.actor_user_id.in_(office_user_ids))
    if (
        db.scalar(select(ApplicationHistory.id).where(or_(*history_filters)).limit(1))
        is not None
    ):
        return True

    return False


@router.delete("/offices/{office_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_office(
    office_id: int,
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Hard-delete an unreferenced office and its linked OFFICE user, or return 409."""
    conflict_detail = (
        "Cannot delete office because it is referenced by existing students, forms, "
        "workflows, or applications. Deactivate the office instead to preserve audit integrity."
    )

    office = db.scalar(select(Office).where(Office.id == office_id).with_for_update())
    if office is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Office not found",
        )

    office_users = list(
        db.scalars(
            select(User)
            .where(User.office_id == office.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).all()
    )
    office_user_ids = [u.id for u in office_users]

    if _has_office_references(db, office.id, office_user_ids):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=conflict_detail,
        )

    try:
        for office_user in office_users:
            db.delete(office_user)
        db.flush()
        db.delete(office)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=conflict_detail,
        ) from exc

    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/stats", response_model=AdminStatsResponse)
def get_admin_stats(
    response: Response,
    days: int = Query(default=30, ge=7, le=365),
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Return operational KPIs, form completions, office workloads, and daily UTC trends."""
    response.headers["Cache-Control"] = "no-store"

    office_rows = db.execute(
        select(Office.id, Office.name, Office.office_type, Office.is_active)
    ).all()
    total_offices = len(office_rows)
    active_offices = sum(1 for row in office_rows if row.is_active)

    total_students = (
        db.scalar(select(func.count(User.id)).where(User.role == "STUDENT")) or 0
    )

    total_forms, published_forms = db.execute(
        select(
            func.count(Form.id),
            func.count(Form.id).filter(Form.is_published.is_(True)),
        )
    ).one()

    status_rows = db.execute(
        select(Application.status, func.count(Application.id)).group_by(
            Application.status
        )
    ).all()

    applications_by_status: dict[str, int] = {
        "IN_PROGRESS": 0,
        "CORRECTION_REQUIRED": 0,
        "APPROVED": 0,
        "REJECTED": 0,
    }
    total_applications = 0
    for app_status, count in status_rows:
        count_int = int(count)
        applications_by_status[app_status] = count_int
        total_applications += count_int

    completed_applications = (
        applications_by_status["APPROVED"] + applications_by_status["REJECTED"]
    )

    avg_hours_raw = db.scalar(
        select(
            func.avg(
                func.extract("epoch", Application.completed_at - Application.submitted_at)
                / 3600.0
            )
        ).where(
            Application.status.in_(FINALIZED_STATUSES),
            Application.completed_at.is_not(None),
            Application.completed_at >= Application.submitted_at,
        )
    )
    avg_processing_time_hours = (
        round(float(avg_hours_raw), 4) if avg_hours_raw is not None else None
    )

    completed_count_expr = func.count(Application.id)
    completed_form_rows = db.execute(
        select(
            Form.id,
            Form.title,
            completed_count_expr.label("completed_count"),
            func.count(Application.id)
            .filter(Application.status == "APPROVED")
            .label("approved_count"),
            func.count(Application.id)
            .filter(Application.status == "REJECTED")
            .label("rejected_count"),
        )
        .join(Form, Application.form_id == Form.id)
        .where(Application.status.in_(FINALIZED_STATUSES))
        .group_by(Form.id, Form.title)
        .order_by(completed_count_expr.desc(), Form.title.asc())
    ).all()
    completed_by_form = [
        FormCompletionStat(
            form_id=int(row.id),
            form_title=row.title,
            completed_count=int(row.completed_count),
            approved_count=int(row.approved_count),
            rejected_count=int(row.rejected_count),
        )
        for row in completed_form_rows
    ]

    issued_rows = db.execute(
        select(Form.issued_by_office_id, func.count(Application.id))
        .join(Form, Application.form_id == Form.id)
        .group_by(Form.issued_by_office_id)
    ).all()
    issued_by_office = {int(office_id): int(cnt) for office_id, cnt in issued_rows}

    pending_rows = db.execute(
        select(Application.current_office_id, func.count(Application.id))
        .where(
            Application.status == "IN_PROGRESS",
            Application.current_office_id.is_not(None),
        )
        .group_by(Application.current_office_id)
    ).all()
    pending_by_office = {
        int(office_id): int(cnt)
        for office_id, cnt in pending_rows
        if office_id is not None
    }

    actions_rows = db.execute(
        select(ApplicationHistory.stage_office_id, func.count(ApplicationHistory.id))
        .where(
            ApplicationHistory.stage_office_id.is_not(None),
            ApplicationHistory.action.in_(OFFICE_REVIEW_ACTIONS),
        )
        .group_by(ApplicationHistory.stage_office_id)
    ).all()
    actions_by_office = {
        int(office_id): int(cnt)
        for office_id, cnt in actions_rows
        if office_id is not None
    }

    office_stats = [
        OfficeApplicationStat(
            office_id=int(row.id),
            office_name=row.name,
            office_type=cast(OfficeType, row.office_type),
            issued_applications=issued_by_office.get(int(row.id), 0),
            pending_inbox=pending_by_office.get(int(row.id), 0),
            actions_taken=actions_by_office.get(int(row.id), 0),
        )
        for row in office_rows
    ]
    office_stats.sort(
        key=lambda item: (
            -(item.issued_applications + item.pending_inbox + item.actions_taken),
            item.office_name,
        )
    )

    today_utc = datetime.now(timezone.utc).date()
    start_date = today_utc - timedelta(days=days - 1)
    window_start = datetime(
        start_date.year, start_date.month, start_date.day, tzinfo=timezone.utc
    )

    submitted_day = func.date(func.timezone("UTC", Application.submitted_at))
    submitted_trend_rows = db.execute(
        select(submitted_day.label("day"), func.count(Application.id))
        .where(Application.submitted_at >= window_start)
        .group_by(submitted_day)
    ).all()
    submitted_by_day = {row.day: int(row[1]) for row in submitted_trend_rows}

    completed_day = func.date(func.timezone("UTC", Application.completed_at))
    completed_trend_rows = db.execute(
        select(completed_day.label("day"), func.count(Application.id))
        .where(
            Application.completed_at.is_not(None),
            Application.completed_at >= window_start,
            Application.status.in_(FINALIZED_STATUSES),
        )
        .group_by(completed_day)
    ).all()
    completed_by_day = {row.day: int(row[1]) for row in completed_trend_rows}

    trends = [
        ApplicationTrendPoint(
            date=day.isoformat(),
            submitted=submitted_by_day.get(day, 0),
            completed=completed_by_day.get(day, 0),
        )
        for day in (start_date + timedelta(days=offset) for offset in range(days))
    ]

    return AdminStatsResponse(
        total_offices=total_offices,
        active_offices=active_offices,
        total_students=int(total_students),
        total_forms=int(total_forms or 0),
        published_forms=int(published_forms or 0),
        total_applications=total_applications,
        applications_by_status=applications_by_status,
        completed_applications=completed_applications,
        avg_processing_time_hours=avg_processing_time_hours,
        completed_by_form=completed_by_form,
        office_stats=office_stats,
        trends=trends,
    )


@router.get("/users", response_model=list[UserResponse])
def list_users(
    response: Response,
    role: Literal["ADMIN", "OFFICE", "STUDENT"] | None = Query(default=None),
    is_active: bool | None = Query(default=None),
    department_id: int | None = Query(default=None, ge=1),
    search: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """List users with optional filtering, total count header, and newest-first pagination."""
    filters = []
    if role is not None:
        filters.append(User.role == role)
    if is_active is not None:
        filters.append(User.is_active.is_(is_active))
    if department_id is not None:
        filters.append(User.department_id == department_id)

    pattern = build_ilike_pattern(search)
    if pattern is not None:
        filters.append(
            or_(
                User.full_name.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
                User.roll_number.ilike(pattern, escape="\\"),
            )
        )

    total = db.scalar(select(func.count(User.id)).where(*filters)) or 0
    response.headers["X-Total-Count"] = str(total)

    stmt = (
        select(User)
        .where(*filters)
        .order_by(User.created_at.desc(), User.id.desc())
        .offset(offset)
        .limit(limit)
    )
    return list(db.scalars(stmt).all())


@router.post(
    "/users/{user_id}/reset-password",
    status_code=status.HTTP_204_NO_CONTENT,
)
def reset_user_password(
    user_id: int,
    payload: AdminResetPasswordRequest,
    current_admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Reset a student or office user's password and immediately revoke existing JWTs."""
    user = _lock_user_or_404(db, user_id)
    if user.id == current_admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Use /api/auth/change-password to change your own password",
        )
    if user.role == "ADMIN":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot reset another admin's password",
        )

    user.password_hash = hash_password(payload.new_password)
    user.token_version += 1
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/users/{user_id}/status", response_model=UserResponse)
def update_user_status(
    user_id: int,
    payload: UserStatusUpdateRequest,
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Activate or deactivate a student account, revoking JWTs on deactivation."""
    user = _lock_user_or_404(db, user_id)
    if user.role == "ADMIN":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot change status of admin accounts",
        )
    if user.role == "OFFICE":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Use /api/admin/offices/{office_id}/status to manage office accounts",
        )

    user.is_active = payload.is_active
    if not payload.is_active:
        user.token_version += 1

    db.commit()
    db.refresh(user)
    return user
