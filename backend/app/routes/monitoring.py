from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app import schemas
from app.auth import require_manager
from app.database import get_db
from app.services.processing_monitoring import build_processing_report

router = APIRouter(
    prefix="/monitoring",
    tags=["Monitoring"],
    dependencies=[Depends(require_manager)],
)


@router.get("/document-processing", response_model=schemas.DocumentProcessingMonitoring)
def document_processing_report(
    waiting_minutes: int = Query(default=30, ge=1, le=1440),
    db: Session = Depends(get_db),
):
    """Read-only: documents per status, Partial/Failed rates, stuck jobs, turnaround."""
    return build_processing_report(db, waiting_minutes=waiting_minutes)
