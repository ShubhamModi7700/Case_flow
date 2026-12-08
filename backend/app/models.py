from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Float,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from pgvector.sqlalchemy import Vector
from sqlalchemy.orm import relationship

from app.database import Base


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id = Column(
        Integer,
        primary_key=True,
        index=True,
    )

    email = Column(
        String(255),
        unique=True,
        nullable=False,
        index=True,
    )

    full_name = Column(
        String(200),
        nullable=False,
    )

    hashed_password = Column(
        String(500),
        nullable=False,
    )

    role = Column(
        String(50),
        nullable=False,
        default="User",
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )


class LoginThrottle(Base):
    """Failed-login counter of one email or IP key (step 31; sql/login_throttles.sql).

    key_hash is a keyed hash, never the email or IP itself. Logic and limits:
    services/login_throttle.py.
    """

    __tablename__ = "login_throttles"

    key_hash = Column(String(64), primary_key=True)
    scope = Column(String(10), nullable=False)
    failures = Column(Integer, nullable=False, default=0, server_default="0")
    window_started_at = Column(DateTime(timezone=True), nullable=True)
    blocked_until = Column(DateTime(timezone=True), nullable=True)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class Case(Base):
    __tablename__ = "cases"

    id = Column(Integer, primary_key=True, index=True)

    title = Column(String(255), nullable=False)
    company = Column(String(200), nullable=True)
    department = Column(String(200), nullable=True)
    category = Column(String(50), nullable=False)

    external_contact = Column(String(200), nullable=True)
    responsible_person = Column(String(200), nullable=True)

    status = Column(
        String(50),
        nullable=False,
        default="New",
    )

    risk = Column(
        String(20),
        nullable=False,
        default="Low",
    )

    risk_reason = Column(Text, nullable=True)
    suggested_risk = Column(String(20), nullable=True)
    suggested_risk_reason = Column(Text, nullable=True)
    risk_is_manual = Column(
        Boolean,
        nullable=False,
        default=False,
    )

    management_summary = Column(Text, nullable=True)
    financial_amount = Column(Numeric(14, 2), nullable=True)
    description = Column(Text, nullable=True)
    next_action = Column(Text, nullable=True)

    primary_deadline = Column(Date, nullable=True)
    follow_up_date = Column(Date, nullable=True)

    is_archived = Column(
        Boolean,
        nullable=False,
        default=False,
    )

    ai_summary = Column(Text, nullable=True)
    suggested_next_action = Column(Text, nullable=True)
    risk_summary = Column(Text, nullable=True)

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )

    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
    )

    tasks = relationship(
        "Task",
        back_populates="case",
        cascade="all, delete-orphan",
    )

    documents = relationship(
        "Document",
        back_populates="case",
        passive_deletes=True,
    )

    history_entries = relationship(
        "History",
        back_populates="case",
        cascade="all, delete-orphan",
    )

    access_entries = relationship(
        "CaseAccess",
        back_populates="case",
        cascade="all, delete-orphan",
    )

    deadlines = relationship(
        "CaseDeadline",
        back_populates="case",
        cascade="all, delete-orphan",
    )


class CaseDeadline(Base):
    """One deadline of a case (step 25; sql/case_deadlines.sql).

    Status and type values: services/case_deadlines.py. cases.primary_deadline
    is kept equal to the earliest confirmed deadline of an open case.
    """

    __tablename__ = "case_deadlines"

    id = Column(Integer, primary_key=True, index=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), nullable=False)
    due_date = Column(Date, nullable=False)
    deadline_type = Column(String(40), nullable=False, default="Sonstige", server_default="Sonstige")
    description = Column(String(500), nullable=True)
    source_document_id = Column(Integer, ForeignKey("documents.id", ondelete="SET NULL"), nullable=True)
    source_page = Column(Integer, nullable=True)
    source_passage = Column(Text, nullable=True)
    source_suggestion_id = Column(
        Integer, ForeignKey("ai_document_suggestions.id", ondelete="SET NULL"), nullable=True
    )
    preparation_lead_days = Column(Integer, nullable=False)
    status = Column(String(20), nullable=False, default="suggested", server_default="suggested")
    created_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    confirmed_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    confirmed_at = Column(DateTime(timezone=True), nullable=True)
    closed_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    closed_at = Column(DateTime(timezone=True), nullable=True)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)

    case = relationship("Case", back_populates="deadlines")


class CaseAccess(Base):
    __tablename__ = "case_access"
    __table_args__ = (
        UniqueConstraint("case_id", "user_id", name="uq_case_access_case_user"),
    )

    id = Column(Integer, primary_key=True, index=True)
    case_id = Column(
        Integer,
        ForeignKey("cases.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    can_edit = Column(Boolean, nullable=False, default=False)

    case = relationship("Case", back_populates="access_entries")
    user = relationship("User")


class Task(Base):
    __tablename__ = "tasks"

    id = Column(Integer, primary_key=True, index=True)

    case_id = Column(
        Integer,
        ForeignKey("cases.id", ondelete="CASCADE"),
        nullable=False,
    )

    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    category = Column(String(120), nullable=True, index=True)
    responsible_person = Column(String(500), nullable=True)

    due_date = Column(Date, nullable=True)

    priority = Column(
        String(20),
        nullable=False,
        default="Medium",
    )

    status = Column(
        String(20),
        nullable=False,
        default="Open",
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )

    case = relationship(
        "Case",
        back_populates="tasks",
    )


class Document(Base):
    __tablename__ = "documents"

    id = Column(Integer, primary_key=True, index=True)

    case_id = Column(
        Integer,
        ForeignKey("cases.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )

    file_name = Column(String(255), nullable=False)
    storage_path = Column(String(500), nullable=False)
    content_type = Column(String(255), nullable=False)
    file_size = Column(Integer, nullable=False)
    description = Column(Text, nullable=True)
    uploaded_by = Column(String(200), nullable=True)

    uploaded_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )

    processing_status = Column(String(40), nullable=False, default="Uploaded")
    processing_error = Column(Text, nullable=True)
    embedding_status = Column(String(40), nullable=False, default="Pending")
    chunk_count = Column(Integer, nullable=False, default=0)
    processed_at = Column(DateTime(timezone=True), nullable=True)
    # "evidence" (default) or "draft" (services/document_roles.py). A draft
    # is never case evidence for any AI function (sql/document_role.sql).
    document_role = Column(String(20), nullable=False, default="evidence", server_default="evidence")

    case = relationship(
        "Case",
        back_populates="documents",
    )



class DocumentUploadBatch(Base):
    """Owner-scoped durable record of a multi-file upload."""
    __tablename__ = "document_upload_batches"

    id = Column(String(36), primary_key=True)
    owner_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class DocumentUploadBatchItem(Base):
    """One selected file; document_id is populated after storage confirmation."""
    __tablename__ = "document_upload_batch_items"

    id = Column(String(36), primary_key=True)
    batch_id = Column(String(36), ForeignKey("document_upload_batches.id", ondelete="CASCADE"), nullable=False, index=True)
    filename = Column(String(255), nullable=False)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="SET NULL"), nullable=True, unique=True)
    upload_status = Column(String(20), nullable=False, default="Pending")
    upload_error = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class DocumentCaseRoutingEvent(Base):
    """Append-only history of AI suggestions and human case-routing decisions."""
    __tablename__ = "document_case_routing_events"

    id = Column(String(36), primary_key=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True)
    actor_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    event_type = Column(String(32), nullable=False)
    decision = Column(String(32), nullable=False)
    suggested_case_id = Column(Integer, nullable=True)
    assigned_case_id = Column(Integer, nullable=True)
    confidence = Column(Float, nullable=True)
    reason = Column(Text, nullable=True)
    details = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class DocumentProcessingJob(Base):
    """Durable queue: one indexing job per document."""
    __tablename__ = "document_processing_jobs"

    id = Column(Integer, primary_key=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, unique=True, index=True)
    status = Column(String(24), nullable=False, default="Pending", index=True)
    attempts = Column(Integer, nullable=False, default=0)
    available_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    lease_until = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)

class History(Base):
    __tablename__ = "history"

    id = Column(Integer, primary_key=True, index=True)

    case_id = Column(
        Integer,
        ForeignKey("cases.id", ondelete="CASCADE"),
        nullable=False,
    )

    change = Column(String(255), nullable=False)
    note = Column(Text, nullable=True)
    responsible_person = Column(String(200), nullable=True)

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
    )

    case = relationship(
        "Case",
        back_populates="history_entries",
    )

class DocumentChunk(Base):
    __tablename__ = "document_chunks"
    __table_args__ = (
        UniqueConstraint(
            "document_id",
            "chunk_index",
            name="document_chunks_document_id_chunk_index_key",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="SET NULL"), nullable=True, index=True)
    chunk_index = Column(Integer, nullable=False)
    content = Column(Text, nullable=False)
    source_type = Column(String(30), nullable=False)
    page_number = Column(Integer, nullable=True)
    sheet_name = Column(String(255), nullable=True)
    email_section = Column(String(100), nullable=True)
    metadata_json = Column("metadata", JSONB, nullable=False, default=dict)
    token_count = Column(Integer, nullable=True)
    embedding = Column(Vector(1536), nullable=True)
    embedding_model = Column(String(100), nullable=False)
    embedding_version = Column(String(30), nullable=False, default="v1")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class AIQueryLog(Base):
    """Audit record for every Case Assistant request.

    The request is persisted before semantic retrieval starts. This makes it
    possible to prove who asked what, for which case, with which task/model,
    even when retrieval or the OpenAI request later fails.
    """

    __tablename__ = "ai_queries"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    case_id = Column(
        Integer,
        ForeignKey("cases.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    task_type = Column(String(40), nullable=False)
    question = Column(Text, nullable=False)
    provider = Column(String(40), nullable=False, default="openai")
    model_name = Column(String(100), nullable=True)
    prompt_version = Column(String(80), nullable=False)
    status = Column(String(30), nullable=False, default="Started", index=True)
    source_count = Column(Integer, nullable=False, default=0)
    error_message = Column(Text, nullable=True)
    output_json = Column(JSONB, nullable=True)
    started_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    completed_at = Column(DateTime(timezone=True), nullable=True)

    sources = relationship(
        "AIQuerySourceLog",
        back_populates="query",
        cascade="all, delete-orphan",
    )


class AIQuerySourceLog(Base):
    """Snapshot of every evidence chunk supplied to the model for a query.

    Snapshot fields intentionally remain even if a source document/chunk is
    later deleted, while the foreign-key IDs are cleared with SET NULL.
    """

    __tablename__ = "ai_query_sources"
    __table_args__ = (
        UniqueConstraint(
            "ai_query_id",
            "chunk_id",
            name="uq_ai_query_sources_query_chunk",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    ai_query_id = Column(
        Integer,
        ForeignKey("ai_queries.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    document_id = Column(
        Integer,
        ForeignKey("documents.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    chunk_id = Column(
        Integer,
        ForeignKey("document_chunks.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    source_id = Column(String(20), nullable=False)
    filename = Column(String(500), nullable=False)
    document_date = Column(String(100), nullable=True)
    sender = Column(String(500), nullable=True)
    page_number = Column(Integer, nullable=True)
    sheet_name = Column(String(255), nullable=True)
    email_section = Column(String(100), nullable=True)
    similarity = Column(Float, nullable=True)
    used_in_output = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)

    query = relationship("AIQueryLog", back_populates="sources")


class CaseEmbedding(Base):
    __tablename__ = "case_embeddings"

    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), primary_key=True)
    searchable_text = Column(Text, nullable=False)
    embedding = Column(Vector(1536), nullable=True)
    embedding_model = Column(String(100), nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now)


class AIDocumentSuggestion(Base):
    __tablename__ = "ai_document_suggestions"

    id = Column(Integer, primary_key=True, index=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True)
    current_case_id = Column(Integer, ForeignKey("cases.id", ondelete="SET NULL"), nullable=True)
    suggested_case_id = Column(Integer, ForeignKey("cases.id", ondelete="SET NULL"), nullable=True)
    case_match_confidence = Column(Numeric(5, 4), nullable=True)
    suggested_summary = Column(Text, nullable=True)
    suggested_latest_development = Column(Text, nullable=True)
    suggested_deadline = Column(Date, nullable=True)
    deadline_source = Column(Text, nullable=True)
    suggested_next_action = Column(Text, nullable=True)
    suggested_risk = Column(String(20), nullable=True)
    suggested_risk_reason = Column(Text, nullable=True)
    relevant_chunk_ids = Column(JSONB, nullable=False, default=list)
    relevant_document_ids = Column(JSONB, nullable=False, default=list)
    status = Column(String(40), nullable=False, default="Pending")
    model_name = Column(String(100), nullable=True)
    prompt_version = Column(String(50), nullable=True)
    raw_response = Column(JSONB, nullable=True)
    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    reviewed_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)

    @property
    def analysis_coverage(self) -> dict | None:
        """Coverage of the analysed document (audit 1.8a), kept in raw_response."""
        if not isinstance(self.raw_response, dict):
            return None
        value = self.raw_response.get("analysis_coverage")
        return value if isinstance(value, dict) else None

    @property
    def extracted_deadlines(self) -> list[dict]:
        """Deadlines found by the analysis and their outcome (step 25, part 3),
        kept in raw_response. Empty for analyses before prompt v11."""
        if not isinstance(self.raw_response, dict):
            return []
        value = self.raw_response.get("deadlines")
        if not isinstance(value, list):
            return []
        return [item for item in value if isinstance(item, dict) and "outcome" in item]

    @property
    def undated_deadlines(self) -> list[dict]:
        """Deadlines without a fixed date (relative or dropped), kept in
        raw_response. Empty for analyses before prompt v12."""
        if not isinstance(self.raw_response, dict):
            return []
        value = self.raw_response.get("undated_deadlines")
        if not isinstance(value, list):
            return []
        return [item for item in value if isinstance(item, dict) and isinstance(item.get("key"), str)]

    @property
    def undated_handled(self) -> dict[str, int]:
        """Item key -> deadline id, set by "Als Frist anlegen"."""
        if not isinstance(self.raw_response, dict):
            return {}
        value = self.raw_response.get("undated_handled")
        return dict(value) if isinstance(value, dict) else {}


class CaseIntelligenceSnapshot(Base):
    """Persisted Step 14 Case-Intelligence snapshot.

    Freshness is determined from an input fingerprint of authoritative case,
    task and processed-document state. Original documents remain untouched.
    """

    __tablename__ = "case_intelligence_snapshots"

    id = Column(Integer, primary_key=True, index=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True)
    generated_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    ai_query_id = Column(Integer, ForeignKey("ai_queries.id", ondelete="SET NULL"), nullable=True)
    input_fingerprint = Column(String(64), nullable=False, index=True)
    intelligence_json = Column(JSONB, nullable=False)
    work_status_json = Column(JSONB, nullable=False)
    sources_json = Column(JSONB, nullable=False, default=list)
    source_document_ids = Column(JSONB, nullable=False, default=list)
    generated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)



class CaseAISummary(Base):
    __tablename__ = "case_ai_summaries"

    id = Column(Integer, primary_key=True, index=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True)
    short_case_summary = Column(Text, nullable=True)
    document_facts = Column(JSONB, nullable=False, default=list)
    document_fact_sources = Column(JSONB, nullable=False, default=list)
    interpretation = Column(Text, nullable=True)
    responsible_role = Column(String(200), nullable=True)
    action_justification = Column(Text, nullable=True)
    uncertainty_notes = Column(JSONB, nullable=False, default=list)
    latest_development = Column(Text, nullable=True)
    next_required_action = Column(Text, nullable=True)
    # Legacy: no longer written, returned or applied (deadlines live in
    # case_deadlines); kept so older summaries stay readable in the table.
    open_deadline = Column(Date, nullable=True)
    deadline_comment = Column(Text, nullable=True)
    suggested_risk = Column(String(20), nullable=True)
    risk_comment = Column(Text, nullable=True)
    suggested_status = Column(String(30), nullable=True)
    status_reason = Column(Text, nullable=True)
    relevant_document_ids = Column(JSONB, nullable=False, default=list)
    relevant_chunk_ids = Column(JSONB, nullable=False, default=list)
    status = Column(String(30), nullable=False, default="Pending")
    model_name = Column(String(100), nullable=True)
    prompt_version = Column(String(50), nullable=True)
    generated_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    reviewed_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)


class AssistantChatConversation(Base):
    """One KI-Chat conversation of one user in one case (sql/chat_conversations.sql).

    Private like its messages: only its owner lists, reads, extends or deletes it.
    updated_at is the time of the last message, for "newest activity first".
    """
    __tablename__ = "assistant_chat_conversations"
    id = Column(Integer, primary_key=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class AssistantChatMessage(Base):
    """Private per-user, per-case conversation messages. Never share across users."""
    __tablename__ = "assistant_chat_messages"
    id = Column(Integer, primary_key=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # Nullable only for rows written before sql/chat_conversations.sql ran;
    # that file's backfill puts them into "Bisheriger Verlauf".
    conversation_id = Column(Integer, ForeignKey("assistant_chat_conversations.id", ondelete="CASCADE"), nullable=True, index=True)
    role = Column(String(16), nullable=False)
    content = Column(Text, nullable=False)
    response_json = Column(JSONB, nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)


class DraftReview(Base):
    """A stored draft review (Schriftsatz prüfen, sql/draft_reviews.sql).

    The draft's passages that were reviewed are kept in result_json, so the
    review still shows what was reviewed after the draft changes. Freshness
    is computed on read from draft_processed_at and the fingerprint of the
    case's evidence documents.
    """

    __tablename__ = "draft_reviews"

    id = Column(Integer, primary_key=True, index=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="SET NULL"), nullable=True, index=True)
    document_filename = Column(String(255), nullable=False)
    ai_query_id = Column(Integer, ForeignKey("ai_queries.id", ondelete="SET NULL"), nullable=True)
    created_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    prompt_version = Column(String(80), nullable=False)
    strategy_json = Column(JSONB, nullable=False)
    draft_processed_at = Column(DateTime(timezone=True), nullable=True)
    draft_incomplete = Column(Boolean, nullable=False, default=False)
    case_documents_fingerprint = Column(String(64), nullable=False)
    result_json = Column(JSONB, nullable=False)
    sources_json = Column(JSONB, nullable=False, default=list)


class DraftGeneration(Base):
    """A generated draft (Entwurf erstellen, sql/draft_generations.sql).

    The DOCX itself is a Document with the role "draft"; this row keeps the
    settings, the validated result and the case sources. Freshness is
    computed on read: the document still exists, and the fingerprint of the
    case's evidence documents is unchanged.
    """

    __tablename__ = "draft_generations"

    id = Column(Integer, primary_key=True, index=True)
    case_id = Column(Integer, ForeignKey("cases.id", ondelete="CASCADE"), nullable=False, index=True)
    document_id = Column(Integer, ForeignKey("documents.id", ondelete="SET NULL"), nullable=True, index=True)
    document_filename = Column(String(255), nullable=False)
    ai_query_id = Column(Integer, ForeignKey("ai_queries.id", ondelete="SET NULL"), nullable=True)
    created_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utc_now)
    prompt_version = Column(String(80), nullable=False)
    settings_json = Column(JSONB, nullable=False)
    case_documents_fingerprint = Column(String(64), nullable=False)
    result_json = Column(JSONB, nullable=False)
    sources_json = Column(JSONB, nullable=False, default=list)
