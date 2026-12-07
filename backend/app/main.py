import logging
import os
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.sessions import SessionMiddleware

from app import models 
from app.routes import ai, assistant, auth, cases, dashboard, deadlines, documents, draft_generation, draft_review, history, monitoring, tasks, users
from app.routes.timeline import router as timeline_router
from app.routes.cron_processing import router as cron_processing_router

load_dotenv()


def _configure_processing_log() -> None:
    """Show the document phase lines (audit "Monitoring") in the API log.

    The API process has no root log handler, so INFO lines would be dropped.
    Only this logger gets a handler; propagate=False avoids duplicate lines
    if the platform adds a root handler. The worker logs via basicConfig.
    """
    processing_logger = logging.getLogger("caseflow.processing")
    if not processing_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        processing_logger.addHandler(handler)
    processing_logger.setLevel(logging.INFO)
    processing_logger.propagate = False


_configure_processing_log()


def _allowed_origins() -> list[str]:
    configured = os.getenv("FRONTEND_URLS") or os.getenv("FRONTEND_URL", "")

    origins = {
        value.strip().rstrip("/")
        for value in configured.split(",")
        if value.strip()
    }

    origins.update(
        {
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        }
    )

    return sorted(origins)


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield


session_secret = os.getenv("SESSION_SECRET_KEY", "").strip()

if not session_secret:
    raise RuntimeError("SESSION_SECRET_KEY is missing")

is_production = (
    os.getenv("ENVIRONMENT", "development").strip().lower()
    == "production"
)

app = FastAPI(
    title="Case Flow API",
    version="1.1.1",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

app.add_middleware(
    SessionMiddleware,
    secret_key=session_secret,
    session_cookie="caseflow_session",
    max_age=60 * 60 * 8,
    same_site="none" if is_production else "lax",
    https_only=is_production,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(cases.router)
app.include_router(tasks.router)
app.include_router(deadlines.router)
app.include_router(dashboard.router)
app.include_router(history.router)
app.include_router(timeline_router)
app.include_router(documents.router)
app.include_router(users.router)
app.include_router(monitoring.router)
app.include_router(ai.router)
app.include_router(assistant.router)
app.include_router(draft_review.router)
app.include_router(draft_generation.router)
app.include_router(cron_processing_router)


@app.get("/")
def root():
    return {
        "message": "Case-Flow API ist aktiv",
        "version": "1.1.1",
    }


@app.get("/health")
def health():
    return {"status": "ok"}