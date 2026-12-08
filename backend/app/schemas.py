from datetime import date, datetime
from enum import Enum
from typing import Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    PrivateAttr,
    field_validator,
)

class RiskLevel(str, Enum):
    LOW = "Low"
    MEDIUM = "Medium"
    HIGH = "High"


class CaseStatus(str, Enum):
    NEW = "New"
    UNDER_REVIEW = "Under Review"
    IN_PROGRESS = "In Progress"
    WAITING = "Waiting"
    COMPLETED = "Completed"
    CRITICAL = "Critical"


class CaseCategory(str, Enum):
    CUSTOMER = "Customer"
    CONTRACT = "Contract"
    SUPPLIER = "Supplier"
    EMPLOYEE = "Employee"
    PROJECT = "Project"
    OTHER = "Other"


class TaskPriority(str, Enum):
    LOW = "Low"
    MEDIUM = "Medium"
    HIGH = "High"


class TaskStatus(str, Enum):
    OPEN = "Open"
    COMPLETED = "Completed"


class TimelineEventType(str, Enum):
    NOTE = "Note"
    UPDATE = "Update"
    MILESTONE = "Milestone"


def clean_optional_text(value: str | None) -> str | None:
    if value is None:
        return None

    if not isinstance(value, str):
        return value

    cleaned_value = value.strip()

    return cleaned_value or None


def clean_required_text(value: str, field_name: str) -> str:
    if value is None:
        raise ValueError(f"{field_name} is required")

    if not isinstance(value, str):
        return value

    cleaned_value = value.strip()

    if not cleaned_value:
        raise ValueError(f"{field_name} is required")

    return cleaned_value


class CaseBase(BaseModel):
    title: str = Field(
        min_length=1,
        max_length=255,
    )

    company: str | None = Field(
        default=None,
        max_length=255,
    )

    department: str | None = Field(
        default=None,
        max_length=255,
    )

    category: CaseCategory

    external_contact: str | None = Field(
        default=None,
        max_length=255,
    )

    responsible_person: str | None = Field(
        default=None,
        max_length=255,
    )

    status: CaseStatus = CaseStatus.NEW
    risk: RiskLevel = RiskLevel.LOW
    risk_reason: str | None = None
    suggested_risk: RiskLevel | None = None
    suggested_risk_reason: str | None = None
    risk_is_manual: bool = False

    management_summary: str | None = None
    financial_amount: float | None = Field(default=None, ge=0)
    description: str | None = None
    next_action: str | None = None

    primary_deadline: date | None = None
    follow_up_date: date | None = None

    @field_validator("title", mode="before")
    @classmethod
    def normalize_case_title(cls, value: str) -> str:
        return clean_required_text(value, "Title")

    @field_validator(
        "company",
        "department",
        "external_contact",
        "responsible_person",
        "risk_reason",
        "suggested_risk_reason",
        "management_summary",
        "description",
        "next_action",
        mode="before",
    )
    @classmethod
    def normalize_optional_fields(
        cls,
        value: str | None,
    ) -> str | None:
        return clean_optional_text(value)


class CaseAccessInput(BaseModel):
    user_id: int = Field(gt=0)
    can_edit: bool = False


class CaseAccessResponse(BaseModel):
    user_id: int
    full_name: str
    email: EmailStr
    can_edit: bool


def validate_case_schedule_year(value: date | None) -> date | None:
    if value is not None and value.year < 1000:
        raise ValueError("Bitte das vollständige vierstellige Jahr eingeben (z. B. 2026 statt 0026).")
    return value


class CaseCreate(CaseBase):
    access: list[CaseAccessInput] = Field(default_factory=list)

    @field_validator("primary_deadline", "follow_up_date")
    @classmethod
    def validate_schedule_year(cls, value: date | None) -> date | None:
        return validate_case_schedule_year(value)


class CaseUpdate(BaseModel):
    title: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
    )

    company: str | None = Field(
        default=None,
        max_length=255,
    )

    department: str | None = Field(
        default=None,
        max_length=255,
    )

    category: CaseCategory | None = None

    external_contact: str | None = Field(
        default=None,
        max_length=255,
    )

    responsible_person: str | None = Field(
        default=None,
        max_length=255,
    )

    status: CaseStatus | None = None
    risk: RiskLevel | None = None
    risk_reason: str | None = None
    risk_is_manual: bool | None = None

    management_summary: str | None = None
    financial_amount: float | None = Field(default=None, ge=0)
    description: str | None = None
    next_action: str | None = None

    primary_deadline: date | None = None
    follow_up_date: date | None = None
    access: list[CaseAccessInput] | None = None

    @field_validator("primary_deadline", "follow_up_date")
    @classmethod
    def validate_schedule_year(cls, value: date | None) -> date | None:
        return validate_case_schedule_year(value)

    @field_validator("title", mode="before")
    @classmethod
    def normalize_optional_case_title(
        cls,
        value: str | None,
    ) -> str | None:
        if value is None:
            return None
        return clean_required_text(value, "Title")

    @field_validator(
        "company",
        "department",
        "external_contact",
        "responsible_person",
        "risk_reason",
        "management_summary",
        "description",
        "next_action",
        mode="before",
    )
    @classmethod
    def normalize_optional_fields(
        cls,
        value: str | None,
    ) -> str | None:
        return clean_optional_text(value)


RankingClass = Literal["Hoch", "Mittel", "Im Blick", "Geplant"]
RankingDateKind = Literal["deadline", "task", "follow_up"]


class CaseRankingFields(BaseModel):
    """Case-level ranking (services/case_ranking.py). Empty for closed cases."""

    rank: int | None = None
    classification: RankingClass | None = None
    classification_reasons: list[str] = Field(default_factory=list)
    next_step: str | None = None
    next_date: date | None = None
    next_date_kind: RankingDateKind | None = None


class CaseResponse(CaseBase, CaseRankingFields):
    id: int
    is_archived: bool
    access: list[CaseAccessResponse] = Field(default_factory=list)
    user_can_edit: bool = False
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(
        from_attributes=True,
    )



class TaskCreate(BaseModel):
    title: str = Field(
        min_length=1,
        max_length=255,
    )

    description: str | None = None

    category: str | None = Field(default=None, max_length=120)

    responsible_person: str | None = Field(
        default=None,
        max_length=500,
    )

    due_date: date | None = None

    priority: TaskPriority = TaskPriority.MEDIUM
    status: TaskStatus = TaskStatus.OPEN

    @field_validator("title", mode="before")
    @classmethod
    def normalize_title(cls, value: str) -> str:
        return clean_required_text(value, "Task title")

    @field_validator(
        "description",
        "category",
        "responsible_person",
        mode="before",
    )
    @classmethod
    def normalize_optional_fields(
        cls,
        value: str | None,
    ) -> str | None:
        return clean_optional_text(value)


class TaskUpdate(BaseModel):
    title: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
    )

    description: str | None = None

    category: str | None = Field(default=None, max_length=120)

    responsible_person: str | None = Field(
        default=None,
        max_length=500,
    )

    due_date: date | None = None

    priority: TaskPriority | None = None
    status: TaskStatus | None = None

    @field_validator("title", mode="before")
    @classmethod
    def normalize_optional_title(
        cls,
        value: str | None,
    ) -> str | None:
        if value is None:
            return None

        return clean_required_text(value, "Task title")

    @field_validator(
        "description",
        "category",
        "responsible_person",
        mode="before",
    )
    @classmethod
    def normalize_optional_fields(
        cls,
        value: str | None,
    ) -> str | None:
        return clean_optional_text(value)


class TaskResponse(TaskCreate):
    id: int
    case_id: int
    created_at: datetime

    model_config = ConfigDict(
        from_attributes=True,
    )


# Equal to services/case_deadlines.DEADLINE_TYPES and the SQL check
# (tests/test_schema_consistency.py).
DeadlineType = Literal[
    "Antwortfrist",
    "Zahlungsfrist",
    "Gerichtsfrist",
    "Gerichtstermin",
    "Vertragsfrist",
    "Verjährung",
    "Sonstige",
]
DeadlineStatus = Literal["suggested", "confirmed", "rejected", "done"]


class CaseDeadlineCreate(BaseModel):
    due_date: date
    deadline_type: DeadlineType = "Sonstige"
    description: str | None = Field(default=None, max_length=500)
    # None: the default lead of the type (services/case_deadlines.py).
    preparation_lead_days: int | None = Field(default=None, ge=0, le=60)
    # "Als Frist anlegen" in KI-Prüfung: a deadline without a fixed date from
    # a document analysis (raw_response["undated_deadlines"]). Both or neither.
    # Document, page and passage are taken from the stored item, not sent.
    source_suggestion_id: int | None = None
    source_item: str | None = Field(default=None, max_length=20)

    @field_validator("due_date")
    @classmethod
    def validate_due_year(cls, value: date) -> date:
        return validate_case_schedule_year(value)

    @field_validator("description", mode="before")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        return clean_optional_text(value)


class UndatedDeadlineItem(BaseModel):
    """A deadline of the latest analysis of a document that has no fixed
    date in the list: a relative deadline or a dropped item."""

    suggestion_id: int
    item_key: str
    document_id: int
    file_name: str | None = None
    kind: Literal["relative", "dropped"]
    deadline_type: DeadlineType
    description: str | None = None
    source_quote: str | None = None
    # False: the quote is not verbatim in the analysed document.
    quote_found: bool
    source_page: int | None = None
    trigger_event: str | None = None
    # Dropped items: why the item was not put into the list.
    reason: str | None = None
    # Dropped items: the date the AI gave (not checked).
    ai_due_date: str | None = None
    # Set once "Als Frist anlegen" was used for this item.
    created_deadline_id: int | None = None


class CaseDeadlineUpdate(BaseModel):
    due_date: date | None = None
    deadline_type: DeadlineType | None = None
    description: str | None = Field(default=None, max_length=500)
    preparation_lead_days: int | None = Field(default=None, ge=0, le=60)

    @field_validator("due_date")
    @classmethod
    def validate_due_year(cls, value: date | None) -> date | None:
        return validate_case_schedule_year(value)

    @field_validator("description", mode="before")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        return clean_optional_text(value)


class CaseDeadlineResponse(BaseModel):
    id: int
    case_id: int
    due_date: date
    deadline_type: DeadlineType
    description: str | None = None
    preparation_lead_days: int
    preparation_start: date
    status: DeadlineStatus
    source_document_id: int | None = None
    source_file_name: str | None = None
    source_page: int | None = None
    source_passage: str | None = None
    source_suggestion_id: int | None = None
    created_by_name: str | None = None
    created_at: datetime
    confirmed_by_name: str | None = None
    confirmed_at: datetime | None = None
    closed_by_name: str | None = None
    closed_at: datetime | None = None


class RankingDeadline(BaseModel):
    """An open deadline as a dashboard row shows it (step 25, part 2)."""

    due_date: date
    deadline_type: DeadlineType
    preparation_start: date
    status: Literal["suggested", "confirmed"]


class RankedCaseItem(CaseRankingFields):
    case_id: int
    title: str
    company: str | None = None
    responsible_person: str | None = None
    rank: int
    classification: RankingClass
    # The open deadline that decides the row; none if the case has no open deadline.
    deadline: RankingDeadline | None = None


class DashboardToday(BaseModel):
    today: date
    timezone: str = "Europe/Berlin"
    total_open_cases: int
    items: list[RankedCaseItem]


class DashboardWeekItem(RankedCaseItem):
    """next_* describe the case overall; entry_* the date this group is about."""

    entry_kind: RankingDateKind
    entry_step: str
    # The deadline of the entry this item is listed under (entry_kind "deadline").
    entry_deadline: RankingDeadline | None = None


class DashboardWeekGroup(BaseModel):
    day: date
    items: list[DashboardWeekItem]


class DashboardWeek(BaseModel):
    today: date
    through: date
    timezone: str = "Europe/Berlin"
    groups: list[DashboardWeekGroup]




class HistoryResponse(BaseModel):
    id: int
    case_id: int
    change: str
    note: str | None = None
    responsible_person: str | None = None
    created_at: datetime

    model_config = ConfigDict(
        from_attributes=True,
    )



class DocumentResponse(BaseModel):
    id: int
    case_id: int | None = None
    file_name: str
    content_type: str
    file_size: int
    description: str | None = None
    uploaded_by: str | None = None
    uploaded_at: datetime
    processing_status: str = "Uploaded"
    processing_error: str | None = None
    embedding_status: str = "Pending"
    chunk_count: int = 0
    processed_at: datetime | None = None
    company: str | None = None
    department: str | None = None
    # "evidence" or "draft" (services/document_roles.py).
    document_role: str = "evidence"

    model_config = ConfigDict(
        from_attributes=True,
    )


class CaseDocumentResponse(DocumentResponse):
    """A document in GET /cases/:id/documents (Dokumente tab).

    is_new_incoming: uploaded on the last NEW_DOCUMENT_DAYS Berlin calendar
    days (server date), the same window as the ranking reason "Neuer Eingang".
    """

    is_new_incoming: bool = False


class DocumentDownloadResponse(BaseModel):
    download_url: str
    file_name: str
    expires_in: int


class DocumentCaseUpdate(BaseModel):
    case_id: int | None = None


class TimelineEventCreate(BaseModel):
    title: str = Field(
        min_length=1,
        max_length=255,
    )

    description: str | None = None

    event_type: TimelineEventType = TimelineEventType.NOTE

    @field_validator("title", mode="before")
    @classmethod
    def normalize_title(cls, value: str) -> str:
        return clean_required_text(value, "Timeline title")

    @field_validator("description", mode="before")
    @classmethod
    def normalize_description(
        cls,
        value: str | None,
    ) -> str | None:
        return clean_optional_text(value)


class TimelineEventResponse(BaseModel):
    id: str
    case_id: int
    event_type: str
    title: str
    description: str | None = None
    person: str | None = None
    occurred_at: datetime
    is_future: bool = False

    model_config = ConfigDict(
        from_attributes=True,
    )



class LoginRequest(BaseModel):
    email: EmailStr

    password: str = Field(
        min_length=1,
    )


class CurrentUserResponse(BaseModel):
    id: int
    email: EmailStr
    full_name: str
    role: str

    model_config = ConfigDict(
        from_attributes=True,
    )


class LoginResponse(BaseModel):
    message: str
    user: CurrentUserResponse




class UserResponse(BaseModel):
    id: int
    email: EmailStr
    full_name: str
    role: str
    is_active: bool
    created_at: datetime

    model_config = ConfigDict(
        from_attributes=True,
    )


class UserCreate(BaseModel):
    email: EmailStr

    full_name: str = Field(
        min_length=2,
        max_length=200,
    )

    password: str = Field(
        min_length=8,
        max_length=128,
    )

    role: str = "User"
    is_active: bool = True

    @field_validator("full_name", mode="before")
    @classmethod
    def normalize_full_name(cls, value: str) -> str:
        return clean_required_text(value, "Full name")

    @field_validator("role", mode="before")
    @classmethod
    def validate_role(cls, value: str) -> str:
        if not isinstance(value, str):
            return value

        normalized_role = value.strip().title()

        if normalized_role == "Admin":
            normalized_role = "Manager"

        if normalized_role not in {"Manager", "Shareholder", "User", "Viewer"}:
            raise ValueError("Role must be Manager, Shareholder, User or Viewer")

        return normalized_role


class UserUpdate(BaseModel):
    email: EmailStr | None = None

    full_name: str | None = Field(
        default=None,
        min_length=2,
        max_length=200,
    )

    password: str | None = Field(
        default=None,
        min_length=8,
        max_length=128,
    )

    role: str | None = None
    is_active: bool | None = None

    @field_validator("full_name", mode="before")
    @classmethod
    def normalize_optional_full_name(
        cls,
        value: str | None,
    ) -> str | None:
        if value is None:
            return None

        return clean_required_text(value, "Full name")

    @field_validator("role", mode="before")
    @classmethod
    def validate_optional_role(
        cls,
        value: str | None,
    ) -> str | None:
        if value is None:
            return None

        if not isinstance(value, str):
            return value

        normalized_role = value.strip().title()

        if normalized_role == "Admin":
            normalized_role = "Manager"

        if normalized_role not in {"Manager", "Shareholder", "User", "Viewer"}:
            raise ValueError("Role must be Manager, Shareholder, User or Viewer")

        return normalized_role


# Task types of POST /cases/{id}/assistant/query.
AssistantTaskType = Literal["question", "chronology", "evidence", "entities", "intelligence"]
# Removed in the phase 3 cleanup (Schriftsatzvorbereitung and Fallbericht).
# Still accepted by the request schema only so that the route can refuse them
# with a fixed German text (routes/assistant.py) instead of a validation list.
RemovedAssistantTaskType = Literal["brief_evidence", "brief_outline", "brief_draft", "brief_review", "report"]


class ChatMessagePublic(BaseModel):
    id: int
    role: Literal["user", "assistant"]
    content: str
    response: dict | None = None
    created_at: datetime | None = None


class ChatConversationPublic(BaseModel):
    id: int
    title: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


class CaseAssistantQueryRequest(BaseModel):
    question: str = Field(min_length=2, max_length=5000)
    task_type: AssistantTaskType | RemovedAssistantTaskType = "question"


class AssistantEvidenceStatement(BaseModel):
    text: str
    source_ids: list[str] = Field(default_factory=list)


class AssistantChronologyEvent(BaseModel):
    date: str | None = None
    event: str
    significance: str | None = None
    source_ids: list[str] = Field(default_factory=list)


class AssistantEvidenceLink(BaseModel):
    claim: str
    relevance: str | None = None
    source_ids: list[str] = Field(default_factory=list)
    evidence_status: Literal["direct", "indirect", "contradicted", "insufficient"] = "insufficient"
    evidence_reason: str | None = None
    limitations: list[str] = Field(default_factory=list)
    missing_proof: list[str] = Field(default_factory=list)


class AssistantEntity(BaseModel):
    name: str
    entity_type: Literal["Person", "Unternehmen", "Organisation", "Unbekannt"] = "Unbekannt"
    role: str | None = None
    role_is_explicit: bool = False
    source_ids: list[str] = Field(default_factory=list)


class AssistantSource(BaseModel):
    source_id: str
    chunk_id: int
    document_id: int
    filename: str
    document_date: str | None = None
    sender: str | None = None
    page_number: int | None = None
    sheet_name: str | None = None
    email_section: str | None = None
    is_attachment: bool = False
    parent_filename: str | None = None
    root_email_filename: str | None = None
    attachment_depth: int = 0
    # Source document is Partial: only its readable content was available.
    document_incomplete: bool = False
    document_warning: str | None = None
    # The cited chunk no longer exists (document re-processed or deleted,
    # audit 3.9). Set on read by services/chunk_references.py.
    source_unavailable: bool = False
    unavailable_reason: Literal["reprocessed", "document_deleted"] | None = None


class AssistantCaseIssue(BaseModel):
    title: str
    facts: list[AssistantEvidenceStatement] = Field(default_factory=list)
    party_claims: list[AssistantEvidenceStatement] = Field(default_factory=list)
    counterevidence: list[AssistantEvidenceStatement] = Field(default_factory=list)
    gaps: list[str] = Field(default_factory=list)


class AssistantCaseIntelligence(BaseModel):
    issues: list[AssistantCaseIssue] = Field(default_factory=list)
    executive_summary: list[AssistantEvidenceStatement] = Field(default_factory=list)
    key_facts: list[AssistantEvidenceStatement] = Field(default_factory=list)
    documented_obligations: list[AssistantEvidenceStatement] = Field(default_factory=list)
    key_events: list[AssistantChronologyEvent] = Field(default_factory=list)
    key_entities: list[AssistantEntity] = Field(default_factory=list)
    evidence_map: list[AssistantEvidenceLink] = Field(default_factory=list)
    contradictions: list[AssistantEvidenceStatement] = Field(default_factory=list)
    information_gaps: list[str] = Field(default_factory=list)
    unresolved_issues: list[str] = Field(default_factory=list)
    # AI statements without a valid source: not shown as evidence, but listed (audit 4.6).
    unsupported_statements: list[str] = Field(default_factory=list)


class CaseAssistantModelAnswer(BaseModel):
    answer: str
    claims: list[AssistantEvidenceStatement] = Field(default_factory=list)
    contradictions: list[AssistantEvidenceStatement] = Field(default_factory=list)
    missing_information: list[str] = Field(default_factory=list)
    unsupported_statements: list[str] = Field(default_factory=list)
    chronology: list[AssistantChronologyEvent] = Field(default_factory=list)
    evidence: list[AssistantEvidenceLink] = Field(default_factory=list)
    entities: list[AssistantEntity] = Field(default_factory=list)
    intelligence: AssistantCaseIntelligence | None = None


class CoverageDocument(BaseModel):
    document_id: int
    filename: str


class IncompleteCoverageDocument(CoverageDocument):
    processing_error: str | None = None
    supplied: bool = False


class EvidenceCoverage(BaseModel):
    total_documents: int
    ready_documents: int
    failed_documents: int
    other_documents: int
    supplied_documents: int
    supplied_chunks: int
    omitted_documents: list[CoverageDocument] = Field(default_factory=list)
    partial_documents: int = 0
    incomplete_documents: list[IncompleteCoverageDocument] = Field(default_factory=list)
    # Number of AI statements reported in unsupported_statements (audit 4.6).
    unsupported_statements: int = 0


class CaseAssistantResponse(CaseAssistantModelAnswer):
    coverage: EvidenceCoverage | None = None
    task_type: AssistantTaskType = "question"
    sources: list[AssistantSource] = Field(default_factory=list)


class ChatTurnResponse(CaseAssistantResponse):
    """A KI-Chat answer plus the conversation it was stored in (new or given)."""
    conversation_id: int


class AssistantOpenTask(BaseModel):
    id: int
    title: str
    description: str | None = None
    category: str | None = None
    responsible_person: str | None = None
    due_date: date | None = None
    priority: str
    status: str
    is_overdue: bool = False


class AssistantOpenDecision(BaseModel):
    task_id: int
    title: str
    description: str | None = None
    responsible_person: str | None = None
    due_date: date | None = None


class AssistantCaseWorkStatus(BaseModel):
    primary_deadline: date | None = None
    primary_deadline_is_overdue: bool = False
    follow_up_date: date | None = None
    next_action: str | None = None
    open_tasks: list[AssistantOpenTask] = Field(default_factory=list)
    open_decisions: list[AssistantOpenDecision] = Field(default_factory=list)
    note: str


class AssistantCaseIntelligenceFreshness(BaseModel):
    snapshot_id: int | None = None
    status: Literal["current", "outdated"] = "current"
    generated_at: datetime | None = None
    generated_by: int | None = None
    can_refresh: bool = True


class AssistantCaseIntelligenceResponse(BaseModel):
    intelligence: AssistantCaseIntelligence
    work_status: AssistantCaseWorkStatus
    sources: list[AssistantSource] = Field(default_factory=list)
    freshness: AssistantCaseIntelligenceFreshness | None = None


class DocumentProcessingResponse(BaseModel):
    document_id: int
    processing_status: str
    embedding_status: str
    chunk_count: int
    processing_error: str | None = None


class DocumentProcessingWarningsResponse(BaseModel):
    """Full warning list; processing_error shows only a short text (audit 3.10)."""
    document_id: int
    processing_status: str
    total: int
    warnings: list[str] = Field(default_factory=list)


class SuggestedCaseMatch(BaseModel):
    case_id: int | None = None
    confidence: float = Field(default=0, ge=0, le=1)
    reason: str | None = None


class RelevantDocumentResult(BaseModel):
    document_id: int
    reason: str


class ExtractedDeadline(BaseModel):
    """One deadline of the analysed document (step 25, part 3)."""

    deadline_type: DeadlineType
    due_date: date
    description: str
    # Verbatim passage of the analysed document that contains the date;
    # checked in code (services/deadline_extraction.py).
    source_quote: str
    page: int | None = None


class RelativeDeadline(BaseModel):
    """A deadline without a written date, e.g. "binnen 14 Tagen nach Zugang"
    (prompt v12). The person enters the date; the quote is checked in code."""

    deadline_type: DeadlineType
    description: str
    source_quote: str
    # The event that starts the period, if the document names it.
    trigger_event: str | None = None
    page: int | None = None


class DocumentAIAnalysis(BaseModel):
    suggested_summary: str
    latest_development: str | None = None
    # Every deadline of the document (prompt v11); replaces the single
    # recognized_deadline / deadline_source of v10.
    deadlines: list[ExtractedDeadline] = Field(default_factory=list)
    # Deadlines that can only be calculated (prompt v12).
    relative_deadlines: list[RelativeDeadline] = Field(default_factory=list)
    proposed_next_action: str | None = None
    suggested_risk: RiskLevel | None = None
    risk_reason: str | None = None
    suggested_status: CaseStatus | None = None
    status_reason: str | None = None
    document_is_lawyer_letter: bool = False
    document_is_labour_law: bool = False
    detected_financial_amount: float | None = None
    proposed_case: SuggestedCaseMatch
    relevant_documents: list[RelevantDocumentResult] = Field(default_factory=list)
    supporting_chunk_ids: list[int] = Field(default_factory=list)
    uncertainty_notes: list[str] = Field(default_factory=list)




class ManagementFactCitation(BaseModel):
    fact_index: int = Field(ge=0)
    supporting_chunk_ids: list[int] = Field(default_factory=list)


class ManagementFactSource(BaseModel):
    fact_index: int = Field(ge=0)
    document_id: int
    chunk_id: int
    file_name: str
    page_number: int | None = None
    document_date: str | None = None
    sender: str | None = None
    email_section: str | None = None
    # See AssistantSource (audit 3.9).
    source_unavailable: bool = False
    unavailable_reason: Literal["reprocessed", "document_deleted"] | None = None


class ManagementSummaryAnalysis(BaseModel):
    short_case_summary: str
    document_facts: list[str] = Field(default_factory=list)
    document_fact_citations: list[ManagementFactCitation] = Field(default_factory=list)
    interpretation: str | None = None
    responsible_role: str | None = None
    action_justification: str | None = None
    latest_development: str | None = None
    next_required_action: str | None = None
    # No deadline field: deadlines are kept in the case's deadline list
    # (case_deadlines), not in the management summary.
    suggested_risk: RiskLevel
    risk_comment: str
    suggested_status: CaseStatus
    status_reason: str
    relevant_documents: list[RelevantDocumentResult] = Field(default_factory=list)
    supporting_chunk_ids: list[int] = Field(default_factory=list)
    uncertainty_notes: list[str] = Field(default_factory=list)

    # Fact citations that could not be attached to any fact (audit 3.7).
    # Private attribute: not part of the JSON schema sent to the model.
    _invalid_references: list[str] = PrivateAttr(default_factory=list)

    @property
    def invalid_references(self) -> list[str]:
        return self._invalid_references


class CaseAISummaryApproval(BaseModel):
    """An ``open_deadline`` sent by an older browser tab is ignored as an
    unknown field: deadlines are confirmed in the deadline list."""

    short_case_summary: str | None = None
    document_facts: list[str] = Field(default_factory=list)
    interpretation: str | None = None
    responsible_role: str | None = None
    action_justification: str | None = None
    uncertainty_notes: list[str] = Field(default_factory=list)
    latest_development: str | None = None
    next_required_action: str | None = None

    risk: RiskLevel | None = None
    risk_comment: str | None = None
    status: CaseStatus | None = None
    status_reason: str | None = None

    relevant_document_ids: list[int] = Field(default_factory=list)

class AnalysisCoverage(BaseModel):
    """Which chunks of the analysed document the AI saw (audit 1.8a)."""

    total_chunks: int
    fixed_chunks: int
    additional_chunks: int
    used_chunk_indexes: list[int] = Field(default_factory=list)
    used_pages: list[int] = Field(default_factory=list)
    total_pages: int | None = None
    other_document_chunks: int = 0
    complete: bool


class ExtractedDeadlineResult(BaseModel):
    """A deadline the analysis found, and what was done with it."""

    due_date: date
    deadline_type: DeadlineType
    description: str | None = None
    source_page: int | None = None
    source_passage: str | None = None
    # suggested: added to the deadline list; duplicate: the case already had
    # a deadline with this date and type (open, rejected or done); no_case:
    # the document had no case, so nothing was stored.
    outcome: Literal["suggested", "duplicate", "no_case"]


class AISuggestionResponse(BaseModel):
    id: int
    document_id: int
    current_case_id: int | None = None
    suggested_case_id: int | None = None
    case_match_confidence: float | None = None
    suggested_summary: str | None = None
    suggested_latest_development: str | None = None
    suggested_deadline: date | None = None
    deadline_source: str | None = None
    suggested_next_action: str | None = None
    suggested_risk: str | None = None
    suggested_risk_reason: str | None = None
    relevant_chunk_ids: list[int] = Field(default_factory=list)
    # Stored chunk ids that no longer exist (audit 3.9); not in relevant_chunk_ids.
    unavailable_chunk_ids: list[int] = Field(default_factory=list)
    relevant_document_ids: list[int] = Field(default_factory=list)
    status: str
    created_at: datetime
    reviewed_at: datetime | None = None
    analysis_coverage: AnalysisCoverage | None = None
    # From raw_response["deadlines"]; empty for analyses before prompt v11.
    extracted_deadlines: list[ExtractedDeadlineResult] = Field(default_factory=list)

    model_config = ConfigDict(from_attributes=True)


class DocumentAnalysisState(BaseModel):
    document_id: int
    status: Literal["pending", "done", "failed"]


class CaseAnalysisStatusResponse(BaseModel):
    """Automatic analysis after upload (services/auto_analysis.py)."""

    case_status: Literal["running", "done", "failed"] | None = None
    finished_at: datetime | None = None
    documents: list[DocumentAnalysisState] = Field(default_factory=list)


class AISuggestionApproval(BaseModel):
    """Approval of a document analysis. Deadlines are confirmed in the
    deadline list (step 25, part 3); a ``deadline`` sent by an older browser
    tab is ignored as an unknown field."""

    selected_case_id: int
    summary: str | None = None
    latest_development: str | None = None
    next_action: str | None = None
    risk: RiskLevel | None = None
    risk_reason: str | None = None


class CaseAISummaryResponse(BaseModel):
    id: int
    case_id: int
    short_case_summary: str | None = None
    document_facts: list[str] = Field(default_factory=list)
    document_fact_sources: list[ManagementFactSource] = Field(default_factory=list)
    interpretation: str | None = None
    responsible_role: str | None = None
    action_justification: str | None = None
    uncertainty_notes: list[str] = Field(default_factory=list)
    latest_development: str | None = None
    next_required_action: str | None = None
    # open_deadline / deadline_comment of older summaries stay in the table
    # but are not returned (deadlines: case_deadlines).
    suggested_risk: str | None = None
    risk_comment: str | None = None
    suggested_status: str | None = None
    status_reason: str | None = None
    relevant_document_ids: list[int] = Field(default_factory=list)
    relevant_chunk_ids: list[int] = Field(default_factory=list)
    # Stored chunk ids that no longer exist (audit 3.9); not in relevant_chunk_ids.
    unavailable_chunk_ids: list[int] = Field(default_factory=list)
    # Document analyses not yet confirmed when the summary was built; derived
    # on read (services/summary_pending_analyses.py), not stored.
    pending_analysis_ids: list[int] = Field(default_factory=list)
    status: str
    created_at: datetime
    reviewed_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class DocumentCaseDraftResponse(BaseModel):
    title: str
    company: str | None = None
    department: str | None = None
    category: CaseCategory
    external_contact: str | None = None
    description: str | None = None
    management_summary: str | None = None
    next_action: str | None = None
    primary_deadline: date | None = None
    financial_amount: float | None = None


class DocumentCaseCandidateResponse(BaseModel):
    case_id: int
    title: str
    company: str | None = None
    category: str | None = None
    similarity: float | None = None


class DocumentCaseRouteSuggestionResponse(BaseModel):
    document_id: int
    decision: str
    suggested_case_id: int | None = None
    confidence: float
    reason: str
    new_case: DocumentCaseDraftResponse | None = None
    candidates: list[DocumentCaseCandidateResponse] = Field(default_factory=list)


class DocumentCaseRouteConfirmation(BaseModel):
    action: str
    case_id: int | None = None
    new_case: DocumentCaseDraftResponse | None = None


class DocumentCaseRouteConfirmationResponse(BaseModel):
    document_id: int
    case_id: int
    action: str
    message: str
    # True when the case was saved but its search index (case embedding)
    # could not be refreshed (audit finding 4.7).
    case_search_index_update_failed: bool = False


# --- Monitoring of document processing (audit "Monitoring") -----------------


class ProcessingRateWindow(BaseModel):
    """Documents uploaded in the last ``days`` days, by their current status."""

    days: int
    uploaded: int
    finished: int  # Ready + Partial + Failed
    in_progress: int  # Uploaded, Extracting, Chunking, Embedding
    partial: int
    failed: int
    partial_rate: float | None  # partial / finished; None if nothing finished
    failed_rate: float | None


class StuckProcessingJob(BaseModel):
    job_id: int
    document_id: int
    case_id: int | None = None
    reason: Literal["lease_expired", "waiting"]
    status: str
    attempts: int
    since: datetime  # lease expiry, or the time the job became due
    minutes: int


class StuckProcessingJobs(BaseModel):
    waiting_threshold_minutes: int
    lease_minutes: int
    total: int
    items: list[StuckProcessingJob]


class ProcessingTurnaround(BaseModel):
    """Upload to processed_at of Ready/Partial documents, including queue wait."""

    days: int
    count: int
    median_seconds: int | None
    p90_seconds: int | None


class DocumentProcessingMonitoring(BaseModel):
    generated_at: datetime
    documents_by_status: dict[str, int]
    jobs_by_status: dict[str, int]
    rates: list[ProcessingRateWindow]
    stuck_jobs: StuckProcessingJobs
    turnaround: ProcessingTurnaround


# --- Schriftsatz prüfen: draft review (prompts/draft_review.py) ---

DraftReviewKind = Literal[
    "contradiction", "missing_evidence", "strategy_conflict", "legal_risk", "wording_risk"
]
DraftReviewImpact = Literal["Hoch", "Mittel", "Niedrig", "Unklar"]


class DraftReviewModelPoint(BaseModel):
    """One review point as returned by the model (structured output)."""

    kind: DraftReviewKind
    title: str
    explanation: str
    impact: DraftReviewImpact = "Unklar"
    draft_passage_id: str
    draft_quote: str | None = None
    supporting_source_ids: list[str] = Field(default_factory=list)
    contradicting_source_ids: list[str] = Field(default_factory=list)


class DraftReviewModelAnswer(BaseModel):
    points: list[DraftReviewModelPoint] = Field(default_factory=list)


class DraftReviewRequest(BaseModel):
    """Start a draft review. The strategy is free text and required."""

    model_config = ConfigDict(str_strip_whitespace=True)

    document_id: int
    strategy: str = Field(min_length=2, max_length=3000)
    additional_instructions: str | None = Field(default=None, max_length=3000)


class DraftPassage(BaseModel):
    """A passage of the reviewed draft: "Abs. n" (DOCX) or "S. n" (PDF)."""

    passage_id: str
    paragraph: int | None = None
    page_number: int | None = None
    text: str


class DraftReviewPoint(DraftReviewModelPoint):
    """A point after validation: passage id known, quote verbatim or null,
    only valid case source ids."""


class DraftReviewFreshness(BaseModel):
    status: Literal["current", "outdated"]
    reasons: list[Literal["draft_reprocessed", "draft_deleted", "case_documents_changed"]] = Field(default_factory=list)


class DraftReviewResponse(BaseModel):
    id: int
    case_id: int
    document_id: int | None = None
    document_filename: str
    created_at: datetime
    created_by: int | None = None
    prompt_version: str
    strategy: str
    additional_instructions: str | None = None
    # The draft was Partial: only its readable content was reviewed.
    draft_incomplete: bool = False
    # The overlap between two chunks of the draft could not be removed exactly.
    draft_text_uncertain: bool = False
    points: list[DraftReviewPoint] = Field(default_factory=list)
    # The cited passages and the passage before each, in draft order.
    passages: list[DraftPassage] = Field(default_factory=list)
    # Case sources only; the draft is never among them.
    sources: list[AssistantSource] = Field(default_factory=list)
    unsupported_points: int = 0
    freshness: DraftReviewFreshness


# --- Entwurf erstellen: draft generation (prompts/draft_generation.py) ---

DraftGenerationTone = Literal[
    "Sachlich und bestimmt", "Sachlich und verbindlich", "Deeskalierend", "Nachdrücklich"
]
DraftParagraphKind = Literal["fact", "argument", "request", "formal"]


class DraftGenerationModelParagraph(BaseModel):
    """One paragraph as returned by the model (structured output)."""

    kind: DraftParagraphKind
    text: str
    source_ids: list[str] = Field(default_factory=list)


class DraftGenerationModelSection(BaseModel):
    heading: str
    paragraphs: list[DraftGenerationModelParagraph] = Field(default_factory=list)


class DraftGenerationModelAnswer(BaseModel):
    title: str
    sections: list[DraftGenerationModelSection] = Field(default_factory=list)
    open_issues: list[str] = Field(default_factory=list)


class DraftGenerationRequest(BaseModel):
    """Start a draft generation. Dokumenttyp and Adressat are free text (the
    frontend offers fixed values plus "Andere …"); the tone is a fixed value."""

    model_config = ConfigDict(str_strip_whitespace=True)

    document_type: str = Field(min_length=1, max_length=200)
    recipient: str = Field(min_length=1, max_length=200)
    strategy: str = Field(min_length=2, max_length=3000)
    tone: DraftGenerationTone
    additional_instructions: str | None = Field(default=None, max_length=3000)


class DraftGenerationParagraph(DraftGenerationModelParagraph):
    """A paragraph after validation: only valid case source ids. A ``fact``
    without a valid source is kept and marked ``needs_source``."""

    needs_source: bool = False


class DraftGenerationSection(BaseModel):
    heading: str
    paragraphs: list[DraftGenerationParagraph] = Field(default_factory=list)


class DraftGenerationSettings(BaseModel):
    document_type: str
    recipient: str
    strategy: str
    tone: str
    additional_instructions: str | None = None


class DraftGenerationFreshness(BaseModel):
    status: Literal["current", "outdated"]
    reasons: list[Literal["document_deleted", "case_documents_changed"]] = Field(default_factory=list)


class DraftGenerationResponse(BaseModel):
    id: int
    case_id: int
    document_id: int | None = None
    document_filename: str
    # Read live from the generated document; None once it is deleted.
    document_processing_status: str | None = None
    embedding_status: str | None = None
    created_at: datetime
    created_by: int | None = None
    prompt_version: str
    settings: DraftGenerationSettings
    title: str
    sections: list[DraftGenerationSection] = Field(default_factory=list)
    open_issues: list[str] = Field(default_factory=list)
    needs_source_count: int = 0
    # Case sources only; a draft is never among them.
    sources: list[AssistantSource] = Field(default_factory=list)
    freshness: DraftGenerationFreshness
