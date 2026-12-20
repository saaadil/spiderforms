import re
import uuid
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import hash_password, verify_jwt_secret
from app.config import check_upload_dir_ready, settings, verify_upload_dir
from app.crypto import verify_master_kek
from app.database import SessionLocal, get_db
from app.models import User
from app.routers import admin_router, applications_router, auth_router, forms_router
from app.schemas import HealthResponse

REQUEST_ID_PATTERN = re.compile(r"\A[A-Za-z0-9._-]{1,64}\Z")


@asynccontextmanager
async def lifespan(app: FastAPI):
    verify_jwt_secret()
    verify_master_kek()
    verify_upload_dir()
    if settings.SEED_ADMIN_EMAIL and settings.SEED_ADMIN_PASSWORD:
        normalized_email = settings.SEED_ADMIN_EMAIL.strip().lower()
        if normalized_email:
            db = SessionLocal()
            try:
                if not db.query(User).filter(User.role == "ADMIN").first():
                    db.add(
                        User(
                            email=normalized_email,
                            full_name="System Admin",
                            password_hash=hash_password(settings.SEED_ADMIN_PASSWORD),
                            role="ADMIN",
                        )
                    )
                    try:
                        db.commit()
                    except IntegrityError:
                        db.rollback()
            finally:
                db.close()
    yield


app = FastAPI(title="SpiderForms API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "X-Request-ID"],
    expose_headers=["Content-Disposition", "X-Total-Count", "X-Request-ID"],
)


@app.middleware("http")
async def add_security_and_request_id_headers(request: Request, call_next):
    incoming_request_id = request.headers.get("X-Request-ID")
    if incoming_request_id and REQUEST_ID_PATTERN.fullmatch(incoming_request_id):
        request_id = incoming_request_id
    else:
        request_id = uuid.uuid4().hex
    request.state.request_id = request_id

    response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    if response.status_code in (401, 403) or request.url.path.startswith("/api/auth"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response

app.include_router(auth_router.router)
app.include_router(admin_router.router)
app.include_router(forms_router.router)
app.include_router(applications_router.router)


@app.get(
    "/health",
    response_model=HealthResponse,
    responses={503: {"model": HealthResponse}},
    tags=["health"],
)
def health_check(response: Response, db: Session = Depends(get_db)):
    """Read-only readiness probe verifying PostgreSQL connectivity and upload storage access."""
    database_state: Literal["ok", "error"] = "ok"
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        database_state = "error"

    storage_state: Literal["ok", "error"] = "ok"
    try:
        if not check_upload_dir_ready():
            storage_state = "error"
    except Exception:
        storage_state = "error"

    overall: Literal["ok", "degraded"] = (
        "ok"
        if database_state == "ok" and storage_state == "ok"
        else "degraded"
    )
    payload = HealthResponse(
        status=overall,
        database=database_state,
        storage=storage_state,
    )
    if overall == "degraded":
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content=payload.model_dump(),
            headers={"Cache-Control": "no-store"},
        )
    response.headers["Cache-Control"] = "no-store"
    return payload
