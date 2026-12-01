"""The old multipart upload endpoints are removed.

POST /documents and POST /cases/:id/documents stored a file sent through the
backend. The frontend uploads directly to storage since 7f29fdf
(/documents/upload-init, /documents/upload-complete, upload batches), and no
script, scheduler or config called them (docs/plan.md, "Unused code after
phase 2: removed").

GET /documents and GET /cases/:id/documents stay, so the path still exists and
a POST answers 405 Method Not Allowed, not 404. On the old code both POSTs
reach the endpoint and answer 422 (no file sent). No database, no network.
"""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import models
from app.auth import get_current_user
from app.database import get_db
from app.routes import documents


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(documents.router)
    app.dependency_overrides[get_current_user] = lambda: models.User(
        id=1, role="Manager", is_active=True, full_name="Test"
    )
    app.dependency_overrides[get_db] = lambda: None
    return TestClient(app)


def _post_routes() -> set[str]:
    return {
        route.path
        for route in documents.router.routes
        if "POST" in getattr(route, "methods", set())
    }


def test_old_multipart_upload_endpoint_is_removed():
    assert "/documents" not in _post_routes()
    assert _client().post("/documents").status_code == 405


def test_old_case_multipart_upload_endpoint_is_removed():
    assert "/cases/{case_id}/documents" not in _post_routes()
    assert _client().post("/cases/1/documents").status_code == 405
