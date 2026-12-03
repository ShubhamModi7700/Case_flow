import { Fragment, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { api } from "../api";
import {
  CASE_SEARCH_INDEX_HINT,
  confirmDocumentCaseRoute,
  processDocument,
  suggestDocumentCase,
  type DocumentCaseRouteSuggestion,
} from "../services/ai";
import { useAuth } from "../AuthContext";
import { formatBerlinDate } from "../components/case-detail/DocumentsTab";
import ProcessingWarnings from "../components/documents/ProcessingWarnings";
import { useDocumentFileActions } from "../components/documents/useDocumentFileActions";
import type { CaseItem, DocumentItem } from "../types";
import { formatCaseNumber } from "../types/case";
import { formatFileSize } from "../utils/fileHelpers";
import { UPLOAD_ACCEPT, validateUploadFile } from "../utils/uploadPolicy";
import { uploadDirectFile } from "../utils/directUpload";
import {
  FIXED_FAILURE_TEXTS,
  PROCESSING_FAILED_TEXT,
  documentStatusLine,
  failureText,
} from "../utils/documentStatus";
import {
  CONNECTION_FAILED,
  SESSION_EXPIRED,
  allowedBackendText,
  httpStatus,
  isNoResponse,
} from "../utils/userFacingErrors";

// German texts only: no status code, no route, no FastAPI default detail
// ("Not Found"), no Pydantic or exception text. A backend detail is shown only
// when it is one of the fixed German sentences below (exact match).
const RETRY_HINT = "Bitte versuchen Sie es erneut.";

const ALLOWED_DETAILS: ReadonlySet<string> = new Set([
  "Das Dokument wird bereits verarbeitet. Bitte warten Sie, bis die laufende Verarbeitung abgeschlossen ist.",
  "Datei muss erneut vom Browser hochgeladen werden",
  "Upload-Sitzung ungültig oder abgelaufen",
  "Erlaubt: PDF, DOCX, XLSX, EML, MSG",
  "Eine Fall-ID ist erforderlich.",
]);

function getErrorMessage(error: unknown, fallback: string): string {
  if (isNoResponse(error)) return CONNECTION_FAILED;

  const status = httpStatus(error);
  if (status === 401) return SESSION_EXPIRED;
  if (status === 403)
    return "Sie haben keine Berechtigung für diese Aktion.";
  if (status === 404)
    return "Das Dokument oder der Fall wurde nicht gefunden. Bitte laden Sie die Seite neu.";

  return allowedBackendText(error, ALLOWED_DETAILS) ?? `${fallback} ${RETRY_HINT}`;
}

// Texts a "Fehlgeschlagene Uploads" row may show as they are: the backend's
// fixed sentences and this page's own upload texts. Anything else (e.g. the
// job's technical last_error) is replaced by a text for the row's status.
const UPLOAD_ROW_TEXTS: ReadonlySet<string> = new Set([
  "Upload nicht abgeschlossen; Datei erneut auswählen",
  "Nicht unterstütztes Format (PDF, DOCX, XLSX, EML oder MSG).",
  "Die Datei ist leer.",
  "Die Datei überschreitet 100 MB.",
  CONNECTION_FAILED,
  SESSION_EXPIRED,
  `Upload fehlgeschlagen. ${RETRY_HINT}`,
  `Erneuter Upload fehlgeschlagen. ${RETRY_HINT}`,
  ...FIXED_FAILURE_TEXTS,
  ...ALLOWED_DETAILS,
]);

function uploadRowText(item: { status: string; error: string | null; document_id: number | null }): string | null {
  if (item.status === "Partial") return null;
  const text = item.error?.trim() ?? "";
  if (UPLOAD_ROW_TEXTS.has(text)) return text;
  return item.document_id == null
    ? "Der Upload ist fehlgeschlagen."
    : PROCESSING_FAILED_TEXT;
}

// Decisions of the KI routing history (document_case_routing_events.decision).
const ROUTING_DECISION_LABELS: Record<string, string> = {
  existing_case: "Bestehender Fall",
  new_case: "Neuer Fall",
  assign_existing: "Bestehendem Fall zugeordnet",
  create_new: "Neuer Fall angelegt",
  uncertain: "Unklar",
  manual_reassignment: "Manuelle Korrektur",
};

function getCaseLabel(item: CaseItem): string {
  const caseNumber = formatCaseNumber(item.id);
  const title = item.title?.trim();
  const company = item.company?.trim();

  return [
    caseNumber,
    title,
    company && company !== title ? company : null,
  ]
    .filter(Boolean)
    .join(" — ");
}

type RoutingEvent = {
  id: string;
  event_type: string;
  decision: string;
  suggested_case_id: number | null;
  assigned_case_id: number | null;
  confidence: number | null;
  reason: string | null;
  details: { candidates?: Array<{ case_id: number; title: string; similarity: number | null }>; previous_case_id?: number | null } | null;
  created_at: string | null;
};

type UploadBatchItem = {
  id: string;
  filename: string;
  document_id: number | null;
  status: string;
  error: string | null;
};
type UploadBatch = {
  id: string;
  created_at: string;
  case_id: number | null;
  total: number;
  counts: Record<string, number>;
  items: UploadBatchItem[];
};

// Status groups for the quick filters and the row chip. Every document is in
// exactly one group: a failure anywhere wins, then Ready (both steps Ready),
// then Partial, everything else is still pending.
type StatusGroup = "ready" | "partial" | "pending" | "failed";
const FAILED_STATES = ["Failed", "Error"];

function documentStatusGroup(item: DocumentItem): StatusGroup {
  if (
    FAILED_STATES.includes(item.processing_status) ||
    FAILED_STATES.includes(item.embedding_status)
  ) {
    return "failed";
  }
  if (item.processing_status === "Ready" && item.embedding_status === "Ready") {
    return "ready";
  }
  if (item.processing_status === "Partial") return "partial";
  return "pending";
}

const STATUS_FILTERS: { value: "all" | StatusGroup; label: string }[] = [
  { value: "all", label: "Alle" },
  { value: "ready", label: "Bereit" },
  { value: "partial", label: "Teilweise verarbeitet" },
  { value: "pending", label: "Ausstehend" },
  { value: "failed", label: "Fehler" },
];

const STATUS_CHIP: Record<StatusGroup, { label: string; className: string }> = {
  ready: { label: "Bereit", className: "bg-success-soft text-success" },
  partial: { label: "Teilweise verarbeitet", className: "bg-warning-soft text-warning" },
  pending: { label: "Ausstehend", className: "bg-surface-muted text-ink-soft" },
  failed: { label: "Fehler", className: "bg-danger-soft text-danger" },
};

function readStatusFilter(value: string | null): "all" | StatusGroup {
  return STATUS_FILTERS.some((item) => item.value === value)
    ? (value as "all" | StatusGroup)
    : "all";
}

// Styles of Alle Vorgänge (CaseList.tsx) and the design tokens in index.css.
const CONTROL =
  "rounded-control border border-line bg-surface px-4 py-2.5 text-sm text-ink-soft disabled:cursor-not-allowed disabled:opacity-50";
const PRIMARY_BUTTON =
  "rounded-control bg-brand px-5 py-3 text-sm font-semibold text-white hover:bg-brand/90 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY_BUTTON =
  "rounded-control border border-line bg-brand-soft px-4 py-2 text-sm font-semibold text-brand disabled:cursor-not-allowed disabled:opacity-50";
const GHOST_BUTTON =
  "rounded-control border border-line px-4 py-2 text-sm font-semibold text-ink-soft hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50";
const LINK_BUTTON =
  "whitespace-nowrap font-semibold text-brand hover:underline disabled:cursor-not-allowed disabled:opacity-50";
const CARD = "rounded-card border border-line bg-surface p-5";

export default function DocumentsPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const canEdit = user?.role === "Manager" || user?.role === "User";
  const isManager = user?.role === "Manager";


  const [cases, setCases] = useState<CaseItem[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState("");
  const linkedCaseId = searchParams.get("upload") === "1"
    ? searchParams.get("case_id")
    : null;
  const isLinkedCaseValid = linkedCaseId !== null &&
    cases.some((item) => String(item.id) === linkedCaseId);
  const isCaseLocked = isLinkedCaseValid;

  const [files, setFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadResults, setUploadResults] = useState<string[]>([]);
  const [uploadBatches, setUploadBatches] = useState<UploadBatch[]>([]);
  const [batchBusyId, setBatchBusyId] = useState<string | null>(null);
  const [historyDocumentId, setHistoryDocumentId] = useState<number | null>(null);
  const [routingHistory, setRoutingHistory] = useState<RoutingEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [description, setDescription] = useState("");
  // Search and filters live in the URL: ?search=, ?status=, ?case_id=<id>|none.
  // case_id also preselects (and with upload=1 locks) the upload case.
  const urlSearch = searchParams.get("search") ?? "";
  const [search, setSearch] = useState(urlSearch);
  useEffect(() => {
    setSearch(urlSearch);
  }, [urlSearch]);
  const statusFilter = readStatusFilter(searchParams.get("status"));
  const caseFilter = searchParams.get("case_id") || "all";
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // True once a load succeeded, false after a failed one; not reset when a
  // load starts, so a reload after an action keeps the filters usable. While
  // false the chips show no counts and the filters are disabled: a "0" would
  // read as "no documents" when the list is only missing.
  const [listLoaded, setListLoaded] = useState(false);
  const listUnavailable = !listLoaded;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [showUpload, setShowUpload] = useState(false);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [busyDocumentId, setBusyDocumentId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [routeSuggestion, setRouteSuggestion] =
    useState<DocumentCaseRouteSuggestion | null>(null);
  const [routeCaseId, setRouteCaseId] = useState("");
  const [workflowCaseId, setWorkflowCaseId] = useState<number | null>(null);
  const [workflowStage, setWorkflowStage] = useState<
    "idle" | "uploaded" | "routing" | "route-review" | "analyzing" | "review-ready"
  >("idle");

  useEffect(() => {
    if (canEdit && searchParams.get("upload") === "1") {
      setShowUpload(true);
    }
  }, [canEdit, searchParams]);

  async function refreshBatches(): Promise<void> {
    try {
      const response = await api.get<UploadBatch[]>("/documents/batches");
      setUploadBatches(response.data);
    } catch (requestError) {
      console.error("Loading upload batches failed:", requestError);
    }
  }

  useEffect(() => {
    if (!canEdit) return;
    void refreshBatches();
  }, [canEdit]);

  async function retryBatchDocument(item: UploadBatchItem): Promise<void> {
    if (!item.document_id) {
      setError("Bitte wählen Sie die fehlgeschlagene Datei erneut zum Hochladen aus.");
      return;
    }
    try {
      setBatchBusyId(item.id);
      setError("");
      await api.post(`/documents/batches/items/${item.id}/retry`);
      await refreshBatches();
      setNotice(`Verarbeitung von ${item.filename} erneut eingeplant.`);
    } catch (requestError) {
      setError(getErrorMessage(requestError, "Erneute Verarbeitung fehlgeschlagen."));
    } finally {
      setBatchBusyId(null);
    }
  }

  async function resumeBatchUpload(item: UploadBatchItem, file: File, caseId: number | null): Promise<void> {
    if (file.name !== item.filename) {
      setError(`Bitte dieselbe Datei auswählen: ${item.filename}`);
      return;
    }
    const invalid = validateUploadFile(file);
    if (invalid) {
      setError(invalid);
      return;
    }
    try {
      setBatchBusyId(item.id);
      setError("");
      await uploadDirectFile(file, { batchItemId: item.id, caseId });
      setNotice(`${file.name} erfolgreich erneut hochgeladen.`);
      await Promise.all([refreshBatches(), loadData()]);
    } catch (requestError) {
      const message = getErrorMessage(requestError, "Erneuter Upload fehlgeschlagen.");
      setError(message);
      try {
        await api.post(`/documents/batches/items/${item.id}/failed`, { message });
      } catch (reportError) {
        console.error("Could not persist upload failure:", reportError);
      }
      await refreshBatches();
    } finally {
      setBatchBusyId(null);
    }
  }

  async function loadData(): Promise<void> {
    try {
      setLoading(true);
      setError("");
      setLoadFailed(false);

      const [caseResponse, documentResponse] = await Promise.all([
        api.get<CaseItem[]>("/cases/"),
        api.get<DocumentItem[]>("/documents"),
      ]);

      const availableCases = caseResponse.data
        .filter((item) => !item.is_archived)
        .sort((a, b) => a.id - b.id);

      setCases(availableCases);

      const requestedCaseId = searchParams.get("case_id");

      if (
        requestedCaseId &&
        availableCases.some((item) => String(item.id) === requestedCaseId)
      ) {
        setSelectedCaseId(requestedCaseId);
      }

      setDocuments(documentResponse.data);
      setListLoaded(true);
    } catch (requestError) {
      console.error("Loading documents failed:", requestError);
      setLoadFailed(true);
      setListLoaded(false);
      setError(
        httpStatus(requestError) === 401
          ? SESSION_EXPIRED
          : "Die Dokumente konnten nicht geladen werden.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, []);

  async function startAIWorkflow(document: DocumentItem): Promise<void> {
    setBusyDocumentId(document.id);
    setWorkflowCaseId(document.case_id ?? null);
    setRouteSuggestion(null);
    setRouteCaseId("");
    setNotice("");

    try {
      if (!document.case_id) {
        setWorkflowStage("routing");

        const suggestion = await suggestDocumentCase(document.id);

        setRouteSuggestion(suggestion);
        setRouteCaseId(
          suggestion.suggested_case_id
            ? String(suggestion.suggested_case_id)
            : "",
        );
        setWorkflowStage("route-review");
        setNotice(
          "Die KI hat die Fallzuordnung vorbereitet. Bitte bestätigen Sie den passenden Fall, bevor weitere Ergebnisse übernommen werden.",
        );
        return;
      }

      setWorkflowStage("analyzing");

      if (document.embedding_status !== "Ready") {
        await processDocument(document.id);
      }

      setWorkflowCaseId(document.case_id);
      setWorkflowStage("review-ready");
      setNotice(
        "Dokument hochgeladen und für die fallweite KI-Zusammenfassung indexiert.",
      );

      await loadData();
    } catch (requestError) {
      setWorkflowStage("idle");
      throw requestError;
    } finally {
      setBusyDocumentId(null);
    }
  }

  async function uploadDocument(
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (files.length === 0) {
      setError("Bitte wählen Sie mindestens eine Datei aus.");
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    setUploadResults([]);
    setError("");
    setNotice("");

    const failed: File[] = [];
    const results: string[] = [];
    let succeeded = 0;
    let unreportedFailures = 0;
    let singleUploaded: DocumentItem | null = null;

    const selectedFiles = [...files];
    const uploadCaseId = (isCaseLocked ? linkedCaseId : selectedCaseId)
      ? Number(isCaseLocked ? linkedCaseId : selectedCaseId)
      : null;
    let batchItems: { id: string; filename: string }[];
    try {
      const batch = await api.post<{ id: string; items: { id: string; filename: string }[] }>(
        "/documents/batches",
        { filenames: selectedFiles.map((file) => file.name),
          case_id: (isCaseLocked ? linkedCaseId : selectedCaseId) ? Number(isCaseLocked ? linkedCaseId : selectedCaseId) : null },
      );
      batchItems = batch.data.items;
      await refreshBatches();
    } catch (requestError) {
      setUploading(false);
      setError(getErrorMessage(requestError, "Upload-Batch konnte nicht erstellt werden."));
      return;
    }
    let nextFile = 0;
    async function uploadOne(currentFile: File, batchItemId: string): Promise<void> {
      const validationError = validateUploadFile(currentFile);
      try {
        if (validationError) throw new Error(validationError);
        const response = await uploadDirectFile(currentFile, {
          batchItemId,
          caseId: (isCaseLocked ? linkedCaseId : selectedCaseId) ? Number(isCaseLocked ? linkedCaseId : selectedCaseId) : null,
          description: description.trim() || null,
        });

        succeeded += 1;
        singleUploaded = response as DocumentItem;
        const outcome = `✓ ${currentFile.name}`;
        results.push(outcome);
        setUploadResults((previous) => [...previous, outcome]);
      } catch (requestError) {
        failed.push(currentFile);
        // Our own validation text, else a German text; never Error.message.
        const message = validationError ??
          getErrorMessage(requestError, "Upload fehlgeschlagen.");
        try {
          await api.post(`/documents/batches/items/${batchItemId}/failed`, { message });
        } catch (reportError) {
          // The batch item keeps its old status on the server; tell the user (finding 4.7).
          unreportedFailures += 1;
          console.error("Could not persist upload failure:", {
            file: currentFile.name,
            batchItemId,
            caseId: uploadCaseId,
            uploadError: message,
            reportError,
          });
        }
        const outcome = `✗ ${currentFile.name}: ${message}`;
        results.push(outcome);
        setUploadResults((previous) => [...previous, outcome]);
      }

      setUploadProgress((previous) => previous + 1);
    }

    async function worker(): Promise<void> {
      while (nextFile < selectedFiles.length) {
        const index = nextFile++;
        await uploadOne(selectedFiles[index], batchItems[index].id);
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, selectedFiles.length) }, () => worker()));

    setFiles(failed);
    setUploading(false);
    await refreshBatches();

    if (succeeded > 0) {
      setNotice(
        `${succeeded} von ${results.length} Dokumenten gespeichert. Die Extraktion und KI-Verarbeitung erfolgen separat.`,
      );

      try {
        await loadData();
      } catch (refreshError) {
        console.error(refreshError);
      }

      const uploadedDocument = singleUploaded as DocumentItem | null;
      if (
        results.length === 1 &&
        uploadedDocument &&
        !uploadedDocument.case_id
      ) {
        try {
          await startAIWorkflow(uploadedDocument);
        } catch (workflowError) {
          setError(
            getErrorMessage(
              workflowError,
              "Die KI-Fallzuordnung konnte nicht gestartet werden.",
            ),
          );
        }
      }
    }

    if (failed.length > 0) {
      const unreportedHint =
        unreportedFailures > 0
          ? ` Bei ${unreportedFailures} Datei(en) konnte der Fehlerstatus nicht gespeichert werden; die Upload-Übersicht zeigt sie möglicherweise nicht als fehlgeschlagen an.`
          : "";
      setError(
        `${failed.length} Dokument(e) fehlgeschlagen. Sie können die fehlgeschlagenen Dateien erneut hochladen.${unreportedHint}`,
      );
    }
  }

  async function assignCase(
    documentId: number,
    caseId: string,
  ): Promise<void> {
    try {
      setBusyDocumentId(documentId);
      setError("");

      await api.patch(`/documents/${documentId}/case`, {
        case_id: caseId ? Number(caseId) : null,
      });

      await loadData();
    } catch (requestError) {
      console.error("Document assignment failed:", requestError);
      setError(
        getErrorMessage(
          requestError,
          "Die Dokumentzuordnung konnte nicht geändert werden.",
        ),
      );
    } finally {
      setBusyDocumentId(null);
    }
  }

  async function toggleRoutingHistory(documentId: number): Promise<void> {
    if (historyDocumentId === documentId) {
      setHistoryDocumentId(null);
      return;
    }
    setHistoryDocumentId(documentId);
    setRoutingHistory([]);
    setHistoryLoading(true);
    try {
      const response = await api.get<RoutingEvent[]>(`/documents/${documentId}/case-routing-history`);
      setRoutingHistory(response.data);
    } catch (requestError) {
      setError(getErrorMessage(requestError, "Fallzuordnungs-Verlauf konnte nicht geladen werden."));
    } finally {
      setHistoryLoading(false);
    }
  }

  async function deleteDocument(documentId: number): Promise<void> {
    const confirmed = window.confirm(
      "Möchten Sie dieses Dokument wirklich dauerhaft löschen? Dieser Vorgang kann nicht rückgängig gemacht werden.",
    );

    if (!confirmed) return;

    try {
      setBusyDocumentId(documentId);
      setError("");

      await api.delete(`/documents/${documentId}`);
      await loadData();
    } catch (requestError) {
      console.error("Document deletion failed:", requestError);
      setError(
        getErrorMessage(
          requestError,
          "Das Dokument konnte nicht gelöscht werden.",
        ),
      );
    } finally {
      setBusyDocumentId(null);
    }
  }

  async function confirmSuggestedExistingCase(): Promise<void> {
    if (!routeSuggestion || !routeCaseId) {
      setError("Bitte wählen Sie einen bestehenden Fall aus.");
      return;
    }

    try {
      setBusyDocumentId(routeSuggestion.document_id);
      setError("");

      const result = await confirmDocumentCaseRoute(
        routeSuggestion.document_id,
        {
          action: "assign_existing",
          case_id: Number(routeCaseId),
        },
      );

      setWorkflowStage("analyzing");
      setWorkflowCaseId(result.case_id);
      setWorkflowStage("review-ready");
      setRouteSuggestion(null);
      setRouteCaseId("");
      setNotice(
        `${result.message} Das Dokument ist für die fallweite KI-Zusammenfassung bereit.`,
      );

      await loadData();
    } catch (requestError) {
      setError(
        getErrorMessage(
          requestError,
          "Die Fallzuordnung konnte nicht bestätigt werden.",
        ),
      );
    } finally {
      setBusyDocumentId(null);
    }
  }

  async function confirmNewCase(): Promise<void> {
    if (!routeSuggestion?.new_case) {
      setError("Es liegt kein KI-Fallentwurf vor.");
      return;
    }

    try {
      setBusyDocumentId(routeSuggestion.document_id);
      setError("");

      const result = await confirmDocumentCaseRoute(
        routeSuggestion.document_id,
        {
          action: "create_new",
          new_case: routeSuggestion.new_case,
        },
      );

      setWorkflowStage("analyzing");
      setWorkflowCaseId(result.case_id);
      setWorkflowStage("review-ready");
      setRouteSuggestion(null);
      setRouteCaseId("");
      setNotice(
        `${result.message} Das Dokument ist für die fallweite KI-Zusammenfassung bereit.` +
          (result.case_search_index_update_failed ? ` ${CASE_SEARCH_INDEX_HINT}` : ""),
      );

      await loadData();
    } catch (requestError) {
      setError(
        getErrorMessage(
          requestError,
          "Der neue Fall konnte nicht angelegt werden.",
        ),
      );
    } finally {
      setBusyDocumentId(null);
    }
  }

  const { openingId, downloadingId, openDocument, downloadDocument } =
    useDocumentFileActions(setError);

  function updateParams(changes: Record<string, string | null>): void {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearchParams(next, { replace: true });
    setPage(1);
  }

  function changeCaseFilter(value: string): void {
    // A new list filter ends the "upload into the opened case" lock; the
    // preselected upload case stays as it is.
    updateParams({ case_id: value === "all" ? null : value, upload: null });
  }

  function resetFilters(): void {
    setSearch("");
    updateParams({ search: null, status: null, case_id: null, upload: null });
  }

  const hasActiveFilter =
    Boolean(urlSearch) || statusFilter !== "all" || caseFilter !== "all";

  const filteredDocuments = useMemo(() => {
    const query = urlSearch.trim().toLowerCase();
    return documents.filter((item) => {
      const matchesSearch = !query || [
        item.file_name, item.description, item.uploaded_by,
        item.company, item.department,
        item.case_id ? formatCaseNumber(item.case_id) : "",
      ].filter(Boolean).some((value) => String(value).toLowerCase().includes(query));
      const matchesCase = caseFilter === "all" ||
        (caseFilter === "none" ? !item.case_id : String(item.case_id) === caseFilter);
      const matchesStatus = statusFilter === "all" ||
        documentStatusGroup(item) === statusFilter;
      return matchesSearch && matchesCase && matchesStatus;
    });
  }, [documents, urlSearch, caseFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredDocuments.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visibleDocuments = filteredDocuments.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const statusCounts = useMemo(() => {
    const counts: Record<"all" | StatusGroup, number> = {
      all: documents.length, ready: 0, partial: 0, pending: 0, failed: 0,
    };
    for (const item of documents) counts[documentStatusGroup(item)] += 1;
    return counts;
  }, [documents]);

  const caseById = useMemo(
    () => new Map(cases.map((item) => [item.id, item])),
    [cases],
  );

  function caseLinkLabel(caseId: number): string {
    const caseItem = caseById.get(caseId);
    const title = caseItem?.title?.trim();
    return title ? `${formatCaseNumber(caseId)} · ${title}` : formatCaseNumber(caseId);
  }

  // A case_id from a link may name a case outside the list (archived): it
  // still filters, and the select shows it as its own option.
  const caseFilterIsUnlisted =
    caseFilter !== "all" && caseFilter !== "none" &&
    !cases.some((item) => String(item.id) === caseFilter);

  return (
    <div className="p-8 text-ink-soft xl:px-page-gutter">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-6">
        <div>
          <p className="text-kicker font-semibold uppercase tracking-wide text-muted">
            Dokumente / Gesamtübersicht
          </p>

          <h1 className="text-page-title font-bold leading-tight text-ink">
            {!loading && !loadFailed
              ? `Alle ${documents.length} Dokumente`
              : "Dokumente"}
          </h1>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={() => setShowUpload((value) => !value)}
            className={`shrink-0 ${PRIMARY_BUTTON}`}
          >
            {showUpload ? "Upload schließen" : "+ Dokumente hochladen"}
          </button>
        )}
      </header>

      {workflowStage !== "idle" && (
        <section className={`mb-5 ${CARD}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                Dokument-Workflow
              </p>
              <h2 className="mt-1 text-lg font-semibold text-ink">
                Vom Dokument zur bestätigten Maßnahme
              </h2>
            </div>

            {workflowStage === "review-ready" && workflowCaseId && (
              <Link
                to={`/cases/${workflowCaseId}`}
                className="rounded-control bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand/90"
              >
                KI-Vorschläge im Fall prüfen
              </Link>
            )}
          </div>

          <div className="mt-4 grid gap-2 md:grid-cols-5">
            {[
              ["uploaded", "1. Upload"],
              ["routing", "2. Fall erkennen"],
              ["route-review", "3. Zuordnung bestätigen"],
              ["analyzing", "4. Frist & Maßnahme"],
              ["review-ready", "5. Freigabe durch Benutzer"],
            ].map(([stage, label]) => {
              const order = [
                "uploaded",
                "routing",
                "route-review",
                "analyzing",
                "review-ready",
              ];

              const current = order.indexOf(workflowStage);
              const item = order.indexOf(stage);
              const done =
                item < current ||
                (workflowStage === "review-ready" && item === current);
              const active = item === current;

              return (
                <div
                  key={stage}
                  className={`rounded-control border px-3 py-3 text-sm font-semibold ${
                    active
                      ? "border-brand/30 bg-brand-soft text-brand"
                      : done
                        ? "border-success/20 bg-success-soft text-success"
                        : "border-line bg-surface-muted text-muted"
                  }`}
                >
                  {label}
                </div>
              );
            })}
          </div>

          <p className="mt-3 text-xs text-muted">
            KI-Ergebnisse bleiben Vorschläge. Falldaten werden erst
            nach ausdrücklicher Benutzerbestätigung übernommen.
          </p>
        </section>
      )}

      {error && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-card border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          <span>{error}</span>
          {loadFailed && (
            <button
              type="button"
              onClick={() => void loadData()}
              className="rounded-control border border-danger/30 bg-surface px-4 py-2 font-semibold text-danger"
            >
              Erneut versuchen
            </button>
          )}
        </div>
      )}

      {notice && (
        <div role="status" className="mb-5 rounded-card border border-success/20 bg-success-soft p-4 text-sm text-success">
          {notice}
        </div>
      )}

      {routeSuggestion && (
        <section className={`mb-5 ${CARD}`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-brand">
                KI-Fallzuordnung
              </p>

              <h2 className="mt-1 text-xl font-semibold text-ink">
                {routeSuggestion.decision === "new_case"
                  ? "Neuer Fall vorgeschlagen"
                  : routeSuggestion.decision === "existing_case"
                    ? "Bestehender Fall vorgeschlagen"
                    : "Fallzuordnung ist nicht eindeutig"}
              </h2>
            </div>

            <span className="rounded-full bg-brand-soft px-3 py-1 text-sm font-semibold text-brand">
              KI-Sicherheit{" "}
              {Math.round(routeSuggestion.confidence * 100)} %
            </span>
          </div>

          <p className="mt-4 text-sm leading-6 text-ink-soft">
            {routeSuggestion.reason}
          </p>

          {routeSuggestion.candidates.length > 0 && (
            <div className="mt-4 rounded-control border border-line bg-surface-subtle p-4">
              <h3 className="text-sm font-semibold text-ink">Verglichene Fälle</h3>
              <p className="mt-1 text-xs text-muted">Geordnet nach inhaltlicher Ähnlichkeit. Das ist keine Wahrscheinlichkeit; bitte den Inhalt prüfen.</p>
              <ul className="mt-2 space-y-2 text-sm">
                {routeSuggestion.candidates.map((candidate) => (
                  <li key={candidate.case_id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{formatCaseNumber(candidate.case_id)} — {candidate.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {routeSuggestion.new_case && (
            <div className="mt-5 grid gap-3 rounded-control border border-line bg-surface-subtle p-4 text-sm md:grid-cols-2">
              <div>
                <span className="text-xs text-muted">Titel</span>
                <p className="font-semibold text-ink">
                  {routeSuggestion.new_case.title}
                </p>
              </div>

              <div>
                <span className="text-xs text-muted">
                  Unternehmen
                </span>
                <p className="font-semibold text-ink">
                  {routeSuggestion.new_case.company ?? "Zu prüfen"}
                </p>
              </div>

              <div>
                <span className="text-xs text-muted">
                  Kategorie
                </span>
                <p>{routeSuggestion.new_case.category}</p>
              </div>

              <div>
                <span className="text-xs text-muted">Frist</span>
                <p>
                  {routeSuggestion.new_case.primary_deadline ??
                    "Keine erkannt"}
                </p>
              </div>

              <div className="md:col-span-2">
                <span className="text-xs text-muted">
                  Management-Zusammenfassung
                </span>
                <p>
                  {routeSuggestion.new_case.management_summary ??
                    "Keine"}
                </p>
              </div>

              <div className="md:col-span-2">
                <span className="text-xs text-muted">
                  Nächste Maßnahme
                </span>
                <p>
                  {routeSuggestion.new_case.next_action ?? "Keine"}
                </p>
              </div>
            </div>
          )}

          <div className="mt-5 grid gap-3 md:grid-cols-[1fr_auto_auto]">
            <select
              aria-label="Bestehenden Fall für die Zuordnung auswählen"
              value={routeCaseId}
              onChange={(event) =>
                setRouteCaseId(event.target.value)
              }
              className={`w-full ${CONTROL}`}
            >
              <option value="">
                Bestehenden Fall auswählen...
              </option>

              {cases.map((item) => (
                <option key={item.id} value={item.id}>
                  {getCaseLabel(item)}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={
                !routeCaseId ||
                busyDocumentId === routeSuggestion.document_id
              }
              onClick={() =>
                void confirmSuggestedExistingCase()
              }
              className={SECONDARY_BUTTON}
            >
              Diesem Fall zuordnen
            </button>

            {routeSuggestion.new_case && (
              <button
                type="button"
                disabled={
                  busyDocumentId === routeSuggestion.document_id
                }
                onClick={() => void confirmNewCase()}
                className="rounded-control bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand/90 disabled:opacity-50"
              >
                Neuen Fall erstellen
              </button>
            )}
          </div>

          <p className="mt-3 text-xs text-muted">
            Es wird nichts automatisch zugeordnet oder angelegt.
            Erst Ihre Bestätigung speichert die Entscheidung.
          </p>
        </section>
      )}

      {/* Only show actionable upload failures; batch history stays in the backend. */}
      {canEdit && uploadBatches.some((batch) =>
        batch.items.some((item) =>
          item.status === "Failed" || item.status === "Partial"
        )
      ) && (
        <section className="mb-5 rounded-card border border-danger/30 bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-danger">Fehlgeschlagene Uploads</h2>
            <button type="button" onClick={() => void refreshBatches()}
              className={GHOST_BUTTON}>
              Status aktualisieren
            </button>
          </div>
          <ul className="mt-3 space-y-2">
            {uploadBatches.flatMap((batch) =>
              batch.items
                .filter((item) => item.status === "Failed" || item.status === "Partial")
                .map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-sm">
                    <div className="min-w-0">
                      <p title={item.filename} className="truncate font-semibold text-ink">{item.filename}</p>
                      {item.status === "Partial" ? (
                        <p className="mt-1 text-xs text-warning">Teilweise verarbeitet</p>
                      ) : (
                        <p className="mt-1 text-xs text-danger">{uploadRowText(item)}</p>
                      )}
                      {item.document_id != null && (
                        <ProcessingWarnings documentId={item.document_id} processingStatus={item.status} />
                      )}
                    </div>
                    {!item.document_id ? (
                      <label className={`cursor-pointer ${GHOST_BUTTON}`}>
                        Datei erneut auswählen
                        <input type="file" className="sr-only" disabled={batchBusyId === item.id}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            if (file) void resumeBatchUpload(item, file, batch.case_id);
                            event.target.value = "";
                          }} />
                      </label>
                    ) : (
                      <button type="button" disabled={batchBusyId === item.id}
                        onClick={() => void retryBatchDocument(item)}
                        className={GHOST_BUTTON}>
                        Verarbeitung wiederholen
                      </button>
                    )}
                  </li>
                ))
            )}
          </ul>
        </section>
      )}

      {showUpload && canEdit && (
        <section className={`mb-5 ${CARD}`}>
          <h2 className="text-lg font-semibold text-ink">
            Dokumente hochladen
          </h2>

          {linkedCaseId && !isCaseLocked && !loading && (
            <p role="alert" className="mt-3 rounded-control bg-warning-soft p-3 text-sm text-warning">
              Der verlinkte Fall ist nicht verfügbar oder Sie haben keinen Zugriff. Bitte öffnen Sie den Fall erneut.
            </p>
          )}

          <form
            onSubmit={(event) => {
              if (linkedCaseId && !isCaseLocked) {
                event.preventDefault();
                setError("Der verlinkte Fall ist nicht verfügbar.");
                return;
              }
              void uploadDocument(event);
            }}
            className="mt-5 space-y-4"
          >
            <div>
              <label htmlFor="upload-case" className="mb-2 block text-sm font-semibold text-ink">
                Mit Fall verknüpfen (optional)
              </label>

              <select
                id="upload-case"
                value={isCaseLocked ? linkedCaseId : selectedCaseId}
                disabled={isCaseLocked}
                onChange={(event) => {
                  if (!isCaseLocked) setSelectedCaseId(event.target.value);
                }}
                className={`w-full ${CONTROL}`}
              >
                <option value="">
                  Kein verknüpfter Fall
                </option>

                {cases.map((item) => (
                  <option key={item.id} value={item.id}>
                    {getCaseLabel(item)}
                  </option>
                ))}
              </select>
              {isCaseLocked && (
                <p className="mt-1 text-xs text-muted">
                  Dieser Upload wird dem geöffneten Fall zugeordnet. Die Fallauswahl ist hier gesperrt.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="upload-files" className="mb-2 block text-sm font-semibold text-ink">
                Datei
              </label>

              <input
                id="upload-files"
                type="file"
                multiple
                accept={UPLOAD_ACCEPT}
                disabled={uploading}
                onChange={(event) => {
                  setFiles(Array.from(event.target.files ?? []));
                  setUploadResults([]);
                  setUploadProgress(0);
                  setError("");
                }}
                className="block w-full rounded-control border border-dashed border-line bg-surface-subtle p-4 text-sm"
              />

              <p className="mt-2 text-xs text-muted">
                Mehrere Dateien auswählen. Unterstützt: PDF, DOCX, XLSX, EML, MSG;
                maximal 100 MB pro Datei. Direkter Upload zu Supabase Storage.
                Ohne Fallauswahl bleiben Dokumente zunächst unzugeordnet.
              </p>

              {files.length > 0 && (
                <p className="mt-2 text-sm text-ink-soft">
                  {files.length} Datei(en) ausgewählt
                </p>
              )}

              {uploadResults.length > 0 && (
                <ul
                  className="mt-3 max-h-36 overflow-y-auto text-xs"
                  aria-label="Upload-Ergebnisse"
                >
                  {uploadResults.map((result, index) => (
                    <li key={index} className="py-1">
                      {result}
                    </li>
                  ))}
                </ul>
              )}

              {uploading && (
                <p role="status" className="mt-2 text-sm">
                  {uploadProgress} von {files.length} verarbeitet
                </p>
              )}
            </div>

            <div>
              <label htmlFor="upload-description" className="mb-2 block text-sm font-semibold text-ink">
                Beschreibung
              </label>

              <textarea
                id="upload-description"
                value={description}
                onChange={(event) =>
                  setDescription(event.target.value)
                }
                rows={3}
                className={`w-full ${CONTROL}`}
              />
            </div>

            <button
              type="submit"
              disabled={uploading || files.length === 0}
              className={`w-full ${PRIMARY_BUTTON}`}
            >
              {uploading
                ? "Wird hochgeladen..."
                : `Alle hochladen (${files.length})`}
            </button>
          </form>
        </section>
      )}

      {/* Quick filters with counts instead of the former KPI tiles, then
          search and case filter; all three are URL parameters. */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Status" className="flex flex-wrap gap-2">
          {STATUS_FILTERS.map((chip) => {
            const pressed = statusFilter === chip.value;
            return (
              <button
                key={chip.value}
                type="button"
                aria-pressed={pressed}
                disabled={listUnavailable}
                onClick={() =>
                  updateParams({ status: chip.value === "all" ? null : chip.value })
                }
                className={`rounded-full border px-4 py-1.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                  pressed
                    ? "border-brand bg-brand text-white"
                    : "border-line bg-surface text-ink-soft hover:bg-brand-soft"
                }`}
              >
                {chip.label}
                {!listUnavailable && (
                  <>
                    {" "}
                    <span className="tabular-nums">({statusCounts[chip.value]})</span>
                  </>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              updateParams({ search: event.target.value.trim() ? event.target.value : null });
            }}
            placeholder="Dateiname, Unternehmen, Fall suchen..."
            aria-label="Dokumente suchen"
            disabled={listUnavailable}
            className={`w-full sm:w-72 ${CONTROL}`}
          />
          <select
            aria-label="Fall filtern"
            value={caseFilter}
            onChange={(event) => changeCaseFilter(event.target.value)}
            disabled={listUnavailable}
            className={`max-w-56 ${CONTROL}`}
          >
            <option value="all">Alle Fälle</option>
            <option value="none">Ohne Fall</option>
            {caseFilterIsUnlisted && (
              <option value={caseFilter}>{formatCaseNumber(Number(caseFilter))}</option>
            )}
            {cases.map((item) => <option key={item.id} value={item.id}>{getCaseLabel(item)}</option>)}
          </select>
          {hasActiveFilter && (
            <button type="button" onClick={resetFilters} disabled={listUnavailable} className={GHOST_BUTTON}>
              Zurücksetzen
            </button>
          )}
        </div>
      </div>

      {!loading && !loadFailed && (
        <p className="mb-2 text-sm text-muted">
          {filteredDocuments.length} von {documents.length} Dokumenten
        </p>
      )}

      {loading ? (
        <p className="p-6 text-muted">
          Dokumente werden geladen...
        </p>
      ) : loadFailed ? null : filteredDocuments.length === 0 ? (
        <div className="rounded-card border border-line bg-surface p-10 text-center">
          <p className="font-semibold text-ink-soft">
            Keine Dokumente gefunden.
          </p>
        </div>
      ) : (
        <div className="border-t border-line pt-2">
          <table className="w-full table-fixed border-separate border-spacing-y-1">
            <thead className="text-left text-xs font-semibold uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-4 py-2">Dokument</th>
                <th scope="col" className="w-[20%] px-4 py-2">Fall</th>
                <th scope="col" className="w-44 px-4 py-2">Status</th>
                <th scope="col" className="hidden w-28 px-4 py-2 lg:table-cell">Datum</th>
                <th scope="col" className="hidden w-24 px-4 py-2 xl:table-cell">Größe</th>
                <th scope="col" className="w-56 px-4 py-2">
                  <span className="sr-only">Aktionen</span>
                </th>
              </tr>
            </thead>

            <tbody>
              {visibleDocuments.map((item) => {
                const isBusy = busyDocumentId === item.id;
                const expanded = expandedId === item.id;
                const group = documentStatusGroup(item);
                const chip = STATUS_CHIP[group];
                const statusDetail = [
                  documentStatusLine(item.processing_status, item.embedding_status),
                  item.chunk_count > 0 ? `${item.chunk_count} Textabschnitte` : null,
                ].filter(Boolean).join(" · ");
                const subline = [
                  item.description?.trim() || null,
                  `Hochgeladen von ${item.uploaded_by ?? "Unbekannt"}`,
                ].filter(Boolean).join(" · ");
                const uploadedOn = formatBerlinDate(item.uploaded_at);
                const cell = "bg-surface px-4 py-2 align-middle";
                const detailsId = `document-details-${item.id}`;

                return (
                  <Fragment key={item.id}>
                    <tr className="text-sm" data-document-row={item.id}>
                      <td className={`${cell} rounded-l-control`}>
                        <div className="flex min-w-0 items-center gap-2">
                          <span title={item.file_name} className="min-w-0 truncate text-base text-ink">
                            {item.file_name}
                          </span>
                          {item.document_role === "draft" && (
                            <span className="shrink-0 rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning">
                              Entwurf
                            </span>
                          )}
                        </div>
                        <p title={subline} className="mt-0.5 truncate text-[11px] text-muted">
                          {subline}
                        </p>
                        <ProcessingWarnings
                          documentId={item.id}
                          processingStatus={item.processing_status}
                        />
                      </td>

                      <td className={cell}>
                        {item.case_id ? (
                          <Link
                            to={`/cases/${item.case_id}`}
                            title={caseLinkLabel(item.case_id)}
                            className="block truncate text-ink hover:underline"
                          >
                            {caseLinkLabel(item.case_id)}
                          </Link>
                        ) : (
                          <span className="text-muted">Ohne Fall</span>
                        )}
                      </td>

                      <td className={cell}>
                        <span
                          title={statusDetail}
                          className={`inline-flex max-w-full items-center truncate rounded-full px-2.5 py-0.5 text-xs font-semibold ${chip.className}`}
                        >
                          {chip.label}
                        </span>
                      </td>

                      <td className={`${cell} hidden tabular-nums lg:table-cell`}>
                        {uploadedOn ?? "–"}
                      </td>

                      <td className={`${cell} hidden tabular-nums xl:table-cell`}>
                        {formatFileSize(item.file_size)}
                      </td>

                      <td className={`${cell} rounded-r-control`}>
                        <div className="flex flex-wrap justify-end gap-x-3 gap-y-1">
                          <button
                            type="button"
                            disabled={openingId === item.id}
                            onClick={() => void openDocument(item)}
                            className={LINK_BUTTON}
                          >
                            {openingId === item.id ? "Wird geöffnet..." : "Öffnen"}
                          </button>
                          <button
                            type="button"
                            disabled={downloadingId === item.id}
                            onClick={() => void downloadDocument(item)}
                            className={LINK_BUTTON}
                          >
                            {downloadingId === item.id ? "Wird heruntergeladen..." : "Herunterladen"}
                          </button>
                          <button
                            type="button"
                            aria-expanded={expanded}
                            aria-controls={detailsId}
                            onClick={() => setExpandedId(expanded ? null : item.id)}
                            className={LINK_BUTTON}
                          >
                            Details
                          </button>
                          {isManager && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void deleteDocument(item.id)}
                              className={`${LINK_BUTTON} text-danger`}
                            >
                              Löschen
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>

                    {expanded && (
                      <tr id={detailsId} className="text-sm">
                        <td colSpan={6} className="rounded-control bg-surface-subtle px-4 py-3">
                          <div className="flex flex-wrap items-end gap-3">
                            <div className="min-w-64 flex-1">
                              <label htmlFor={`assign-${item.id}`} className="mb-1 block text-xs font-semibold text-muted">
                                Verknüpfter Fall
                              </label>
                              <select
                                id={`assign-${item.id}`}
                                value={item.case_id ?? ""}
                                disabled={isBusy || !canEdit}
                                onChange={(event) =>
                                  void assignCase(item.id, event.target.value)
                                }
                                className={`w-full ${CONTROL}`}
                              >
                                <option value="">
                                  Kein verknüpfter Fall
                                </option>
                                {cases.map((caseItem) => (
                                  <option key={caseItem.id} value={caseItem.id}>
                                    {getCaseLabel(caseItem)}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {!item.case_id && canEdit && (
                              <button
                                type="button"
                                disabled={isBusy || item.embedding_status !== "Ready"}
                                onClick={() => {
                                  void startAIWorkflow(item).catch((requestError) => {
                                    setError(getErrorMessage(requestError, "KI-Fallzuordnung fehlgeschlagen."));
                                  });
                                }}
                                className={SECONDARY_BUTTON}
                              >
                                Zuordnung prüfen
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => void toggleRoutingHistory(item.id)}
                              className={GHOST_BUTTON}
                            >
                              {historyDocumentId === item.id ? "Verlauf schließen" : "KI-Zuordnungsverlauf"}
                            </button>
                          </div>

                          <p className="mt-2 text-xs text-muted">{statusDetail}</p>

                          {item.processing_error && (
                            <p className={`mt-1 text-xs ${group === "partial" ? "text-warning" : "text-danger"}`}>
                              {item.processing_status === "Partial"
                                ? item.processing_error
                                : failureText(item.processing_error)}
                            </p>
                          )}

                          {historyDocumentId === item.id && (
                            <section className="mt-3 rounded-control border border-line bg-surface p-4" aria-label="Fallzuordnungsverlauf">
                              <h3 className="text-sm font-semibold text-ink">Fallzuordnungen und KI-Vorschläge</h3>
                              {historyLoading ? <p className="mt-2 text-sm">Lade Verlauf…</p> : routingHistory.length === 0 ? (
                                <p className="mt-2 text-sm text-muted">Noch keine protokollierten Entscheidungen.</p>
                              ) : (
                                <ul className="mt-3 space-y-3">
                                  {routingHistory.map((event) => (
                                    <li key={event.id} className="rounded-control bg-surface-subtle p-3 text-sm">
                                      <p className="font-semibold text-ink">{[event.event_type === "suggestion" ? "KI-Vorschlag" : event.event_type === "correction" ? "Manuelle Korrektur" : "Bestätigte Zuordnung", event.event_type === "correction" ? null : ROUTING_DECISION_LABELS[event.decision]].filter(Boolean).join(" · ")}</p>
                                      <p className="text-xs text-muted">{event.created_at ? new Date(event.created_at).toLocaleString("de-DE") : "Datum unbekannt"}</p>
                                      {event.reason && <p className="mt-1">{event.reason}</p>}
                                      {event.confidence != null && <p className="mt-1 text-ink-soft">KI-Konfidenz: {Math.round(event.confidence * 100)} %</p>}
                                      {event.assigned_case_id != null && <p className="mt-1">Zugeordneter Fall: {caseLinkLabel(event.assigned_case_id)}</p>}
                                      {event.event_type === "correction" && <p className="mt-1 text-ink-soft">Vorheriger Fall: {event.details?.previous_case_id != null ? caseLinkLabel(event.details.previous_case_id) : "ohne Zuordnung"}</p>}
                                      {event.details?.candidates && event.details.candidates.length > 0 && (
                                        <details className="mt-2"><summary className="cursor-pointer text-brand">Verglichene Kandidaten</summary>
                                          <ul className="mt-1 list-disc pl-5">{event.details.candidates.map((candidate) => <li key={candidate.case_id}>{formatCaseNumber(candidate.case_id)} — {candidate.title}</li>)}</ul>
                                        </details>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </section>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!loading && !loadFailed && filteredDocuments.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-sm">
          <div className="flex items-center gap-3 text-muted">
            <span>{(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredDocuments.length)} von {filteredDocuments.length}</span>
            <select aria-label="Dokumente pro Seite" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }} className="rounded-control border border-line bg-surface px-2 py-2 text-ink-soft">
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Erste Seite" disabled={currentPage <= 1} onClick={() => setPage(1)} className={GHOST_BUTTON}>«</button>
            <button type="button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className={GHOST_BUTTON}>Zurück</button>
            <span className="px-2 text-ink-soft">Seite {currentPage} / {totalPages}</span>
            <button type="button" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)} className={GHOST_BUTTON}>Weiter</button>
            <button type="button" aria-label="Letzte Seite" disabled={currentPage >= totalPages} onClick={() => setPage(totalPages)} className={GHOST_BUTTON}>»</button>
          </div>
        </div>
      )}
    </div>
  );
}
