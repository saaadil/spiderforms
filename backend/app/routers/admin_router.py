from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import hash_password, require_roles
from app.database import get_db
from app.models import Application, Form, Office, User, WorkflowNode
from app.schemas import (
    AdminResetPasswordRequest,
    AdminStatsResponse,
    CreateOfficeRequest,
    OfficeStatusUpdateRequest,
    OfficeUserResponse,
    OfficeWithUserResponse,
    UserResponse,
    UserStatusUpdateRequest,
    build_ilike_pattern,
)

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


@router.get("/stats", response_model=AdminStatsResponse)
def get_admin_stats(
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Return operational counts across offices, students, forms, and applications using SQL aggregates."""
    total_offices, active_offices = db.execute(
        select(
            func.count(Office.id),
            func.count(Office.id).filter(Office.is_active.is_(True)),
        )
    ).one()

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

    return AdminStatsResponse(
        total_offices=int(total_offices or 0),
        active_offices=int(active_offices or 0),
        total_students=int(total_students),
        total_forms=int(total_forms or 0),
        published_forms=int(published_forms or 0),
        total_applications=total_applications,
        applications_by_status=applications_by_status,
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
