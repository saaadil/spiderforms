from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.auth import create_access_token, get_current_user, hash_password, verify_password
from app.database import get_db
from app.models import Office, User
from app.schemas import (
    ChangePasswordRequest,
    DepartmentPublicResponse,
    LoginRequest,
    StudentSignupRequest,
    TokenResponse,
    UserResponse,
)

router = APIRouter(prefix="/api")


@router.post(
    "/auth/signup/student",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["auth"],
)
def signup_student(payload: StudentSignupRequest, db: Session = Depends(get_db)):
    """Register a new student account linked to an active DEPARTMENT office."""
    department = db.scalar(
        select(Office).where(
            Office.id == payload.department_id,
            Office.office_type == "DEPARTMENT",
            Office.is_active.is_(True),
        )
    )
    if department is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or inactive department",
        )

    existing_user = db.scalar(
        select(User).where(
            or_(
                User.roll_number == payload.roll_number,
                User.email == payload.email,
            )
        )
    )
    if existing_user is not None:
        detail = (
            "Roll number already registered"
            if existing_user.roll_number == payload.roll_number
            else "Email already registered"
        )
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)

    student = User(
        roll_number=payload.roll_number,
        email=payload.email,
        full_name=payload.full_name,
        password_hash=hash_password(payload.password),
        role="STUDENT",
        department_id=department.id,
        academic_year=payload.academic_year,
        is_active=True,
    )
    db.add(student)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Roll number or email already registered",
        )

    db.refresh(student)
    return student


@router.post("/auth/login", response_model=TokenResponse, tags=["auth"])
def login(payload: LoginRequest, db: Session = Depends(get_db)):
    """Authenticate students by roll number or office/admin users by email."""
    if "@" in payload.identifier:
        stmt = (
            select(User)
            .options(joinedload(User.office))
            .where(
                User.email == payload.identifier.lower(),
                User.role.in_(("OFFICE", "ADMIN")),
            )
        )
    else:
        stmt = (
            select(User)
            .options(joinedload(User.office))
            .where(
                User.roll_number == payload.identifier.upper(),
                User.role == "STUDENT",
            )
        )

    user = db.scalar(stmt)
    if (
        user is None
        or not verify_password(payload.password, user.password_hash)
        or not user.is_active
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )

    if user.role == "OFFICE" and (user.office is None or not user.office.is_active):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )

    access_token = create_access_token(
        user_id=user.id, role=user.role, token_version=user.token_version
    )
    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
        user=UserResponse.model_validate(user),
    )


@router.post("/auth/change-password", response_model=TokenResponse, tags=["auth"])
def change_password(
    payload: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Verify current password, rotate password hash, increment token_version, and issue a fresh token."""
    user = db.scalar(
        select(User)
        .where(User.id == current_user.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account inactive or not found",
        )

    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )

    if payload.new_password == payload.current_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must be different from current password",
        )

    user.password_hash = hash_password(payload.new_password)
    user.token_version += 1
    db.commit()
    db.refresh(user)

    access_token = create_access_token(
        user_id=user.id, role=user.role, token_version=user.token_version
    )
    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
        user=UserResponse.model_validate(user),
    )


@router.post(
    "/auth/logout-all",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["auth"],
)
def logout_all(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Revoke all existing JWT tokens for the authenticated user by incrementing token_version."""
    user = db.scalar(
        select(User)
        .where(User.id == current_user.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account inactive or not found",
        )

    user.token_version += 1
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/auth/me", response_model=UserResponse, tags=["auth"])
def get_me(current_user: User = Depends(get_current_user)):
    """Return the currently authenticated user's profile."""
    return current_user


@router.get(
    "/public/departments",
    response_model=list[DepartmentPublicResponse],
    tags=["public"],
)
def list_public_departments(db: Session = Depends(get_db)):
    """List active DEPARTMENT offices ordered alphabetically by name."""
    stmt = (
        select(Office)
        .where(
            Office.office_type == "DEPARTMENT",
            Office.is_active.is_(True),
        )
        .order_by(Office.name.asc())
    )
    return db.scalars(stmt).all()
