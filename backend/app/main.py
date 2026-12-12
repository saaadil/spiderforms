from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Response, status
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
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "X-Total-Count"],
)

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
