from collections.abc import Callable
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest
from sqlalchemy.orm import Session

from app.auth import create_access_token, hash_password
from app.database import Base, engine, get_db
from app.main import app
from app.models import Office, User


@pytest.fixture(scope="session", autouse=True)
def ensure_tables() -> None:
    """Create database schema once per pytest session."""
    Base.metadata.create_all(bind=engine)


@pytest.fixture()
def db_session():
    """Provide an isolated SQLAlchemy Session wrapped in a rolled-back outer transaction."""
    connection = engine.connect()
    transaction = connection.begin()
    session = Session(
        bind=connection,
        autoflush=False,
        autocommit=False,
        join_transaction_mode="create_savepoint",
    )
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


@pytest.fixture()
def client(db_session: Session):
    """Yield a FastAPI TestClient wired to the per-test transactional DB session."""

    def _override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_get_db
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.clear()


def auth_headers_for(user: User) -> dict[str, str]:
    """Generate Authorization headers for a test user."""
    token = create_access_token(
        user_id=user.id, role=user.role, token_version=user.token_version
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def admin_user(db_session: Session) -> User:
    """Create an isolated ADMIN user inside the test transaction."""
    suffix = uuid4().hex[:8]
    user = User(
        email=f"admin_{suffix}@test.local",
        full_name=f"Test Admin {suffix}",
        password_hash=hash_password("adminpass123"),
        role="ADMIN",
        is_active=True,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture()
def admin_headers(admin_user: User) -> dict[str, str]:
    """Authorization headers for the isolated ADMIN user."""
    return auth_headers_for(admin_user)


@pytest.fixture()
def office_factory(
    db_session: Session,
) -> Callable[..., tuple[Office, User, dict[str, str]]]:
    """Factory creating an isolated Office, linked OFFICE user, and auth headers."""

    def _create_office(
        *,
        name: str | None = None,
        office_type: str = "DEPARTMENT",
        is_active: bool = True,
        password: str = "officepass123",
    ) -> tuple[Office, User, dict[str, str]]:
        suffix = uuid4().hex[:8]
        office = Office(
            name=name or f"Test {office_type} {suffix}",
            office_type=office_type,
            is_active=is_active,
        )
        db_session.add(office)
        db_session.flush()

        user = User(
            email=f"office_{suffix}@test.local",
            full_name=f"Office Head {suffix}",
            password_hash=hash_password(password),
            role="OFFICE",
            office_id=office.id,
            is_active=is_active,
        )
        db_session.add(user)
        db_session.commit()
        db_session.refresh(office)
        db_session.refresh(user)
        return office, user, auth_headers_for(user)

    return _create_office


@pytest.fixture()
def student_factory(
    db_session: Session,
) -> Callable[..., tuple[User, dict[str, str]]]:
    """Factory creating an isolated STUDENT user and auth headers."""

    def _create_student(
        *,
        department_id: int,
        academic_year: int = 2,
        roll_number: str | None = None,
        email: str | None = None,
        password: str = "studentpass123",
        is_active: bool = True,
    ) -> tuple[User, dict[str, str]]:
        suffix = uuid4().hex[:8].upper()
        user = User(
            roll_number=roll_number or f"T{suffix}",
            email=email or f"student_{suffix.lower()}@test.local",
            full_name=f"Test Student {suffix}",
            password_hash=hash_password(password),
            role="STUDENT",
            department_id=department_id,
            academic_year=academic_year,
            is_active=is_active,
        )
        db_session.add(user)
        db_session.commit()
        db_session.refresh(user)
        return user, auth_headers_for(user)

    return _create_student


@pytest.fixture()
def dept_office_bundle(office_factory) -> tuple[Office, User, dict[str, str]]:
    """Primary active DEPARTMENT office, user, and headers."""
    return office_factory(office_type="DEPARTMENT")


@pytest.fixture()
def second_office_bundle(office_factory) -> tuple[Office, User, dict[str, str]]:
    """Secondary active DEPARTMENT office, user, and headers."""
    return office_factory(office_type="DEPARTMENT")


@pytest.fixture()
def admin_office_bundle(office_factory) -> tuple[Office, User, dict[str, str]]:
    """Active ADMIN_OFFICE office, user, and headers."""
    return office_factory(office_type="ADMIN_OFFICE")


@pytest.fixture()
def student_bundle(
    student_factory, dept_office_bundle: tuple[Office, User, dict[str, str]]
) -> tuple[User, dict[str, str]]:
    """Active year-2 STUDENT user linked to dept_office_bundle."""
    dept_office, _, _ = dept_office_bundle
    return student_factory(department_id=dept_office.id, academic_year=2)
