from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.auth import hash_password
from app.config import settings
from app.database import Base, SessionLocal, engine
from app.models import User
from app.routers import admin_router, auth_router, forms_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    if settings.SEED_ADMIN_EMAIL and settings.SEED_ADMIN_PASSWORD:
        db = SessionLocal()
        try:
            if not db.query(User).filter(User.role == "ADMIN").first():
                db.add(
                    User(
                        email=settings.SEED_ADMIN_EMAIL,
                        full_name="System Admin",
                        password_hash=hash_password(settings.SEED_ADMIN_PASSWORD),
                        role="ADMIN",
                    )
                )
                db.commit()
        finally:
            db.close()
    yield


app = FastAPI(title="SpiderForms API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router.router)
app.include_router(admin_router.router)
app.include_router(forms_router.router)


@app.get("/health")
def health_check():
    return {"status": "ok"}
