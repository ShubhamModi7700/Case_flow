"""Document roles: case evidence or a draft under review (Schriftsatz prüfen).

A document chosen for a draft review gets the role "draft". A draft is not
evidence: retrieval and case analysis for every other AI function leave it
out (Sachverhalt, Risiken, chat, brief functions, management summary,
document analysis). Allowed values match the SQL check in
sql/document_role.sql (tests/test_schema_consistency.py).
"""

from app import models

EVIDENCE = "evidence"
DRAFT = "draft"
DOCUMENT_ROLES = (EVIDENCE, DRAFT)


def is_draft(document: models.Document | None) -> bool:
    return getattr(document, "document_role", None) == DRAFT


def evidence_only(query):
    """Limit a query that includes models.Document to evidence documents."""
    return query.filter(models.Document.document_role != DRAFT)


def draft_document_ids(db, case_id: int) -> set[int]:
    rows = (
        db.query(models.Document.id)
        .filter(models.Document.case_id == case_id, models.Document.document_role == DRAFT)
        .all()
    )
    return {row[0] for row in rows}
