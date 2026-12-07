import { useEffect, useState } from "react";
import type { AxiosResponse } from "axios";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";

import { api } from "../api";
import { useAuth } from "../AuthContext";
import { StatusBadge } from "../components/case-detail/Badges";
import DeleteCaseModal from "../components/case-detail/DeleteCaseModal";
import CaseAssistant from "../components/case-detail/assistant/CaseAssistant";
import DocumentsTab from "../components/case-detail/DocumentsTab";
import DraftCreateTab from "../components/case-detail/DraftCreateTab";
import DraftReviewTab from "../components/case-detail/DraftReviewTab";
import EditCaseModal from "../components/case-detail/EditCaseModal";
import KITab from "../components/case-detail/KITab";
import OverviewTab from "../components/case-detail/OverviewTab";
import PartLoadError from "../components/case-detail/PartLoadError";
import RisksTab from "../components/case-detail/RisksTab";
import SachverhaltTab from "../components/case-detail/SachverhaltTab";
import TabButton from "../components/case-detail/TabButton";
import TimelineTab from "../components/case-detail/TimelineTab";
import TodoTab from "../components/case-detail/TodoTab";
import {
  CASE_TAB_BAR,
  caseTabUrl,
  isTabBarTab,
  resolveCaseTab,
} from "../components/case-detail/caseTabs";
import {
  AnalysisStatusChip,
  useCaseAnalysisStatus,
} from "../components/case-detail/analysisStatus";
import {
  getCaseAISuggestions,
  getManagementSummaries,
} from "../services/ai";
import type {
  CaseUpdatePayload,
  TabName,
} from "../components/case-detail/types";
import {
  type CaseItem,
  type DeadlinePrefill,
  type DocumentItem,
  type TaskItem,
  type TimelineEvent,
  formatCaseNumber,
} from "../types";

type PartState = "loading" | "ready" | "error";

const PART_ERROR = {
  tasks: "Die Aufgaben konnten nicht geladen werden.",
  documents: "Die Dokumente konnten nicht geladen werden.",
  timeline: "Der Verlauf konnte nicht geladen werden.",
};

function applyPart<T>(
  result: PromiseSettledResult<AxiosResponse<T>>,
  setData: (data: T) => void,
  setState: (state: PartState) => void,
  label: string,
): void {
  if (result.status === "fulfilled") {
    setData(result.value.data);
    setState("ready");
  } else {
    console.error(`${label} konnten nicht geladen werden:`, result.reason);
    setState("error");
  }
}

export default function CaseDetail() {
  const { caseId, tab: tabUrlName } = useParams<{
    caseId: string;
    tab?: string;
  }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const isManager = user?.role === "Manager";

  const resolvedTab = resolveCaseTab(tabUrlName);
  const activeTab = resolvedTab.tab;
  const activeTabInBar = isTabBarTab(activeTab);

  // Tab to return to from the review and activity views, which have no tab.
  const stateFrom = (location.state as { from?: unknown } | null)?.from;
  const returnTab: TabName =
    activeTabInBar
      ? activeTab
      : isTabBarTab(stateFrom)
        ? stateFrom
        : "overview";
  const navigationState = { from: returnTab };

  function openTab(tab: TabName): void {
    if (!caseId || tab === activeTab) {
      return;
    }

    navigate(caseTabUrl(caseId, tab), { state: navigationState });
  }

  const [pendingReviewCount, setPendingReviewCount] = useState<
    number | null
  >(null);
  // "Als Frist anlegen" in KI-Prüfung opens the deadline list's add form.
  const [deadlinePrefill, setDeadlinePrefill] = useState<DeadlinePrefill | null>(null);
  useEffect(() => setDeadlinePrefill(null), [caseId]);
  const reviewOpen = activeTab === "review";

  async function loadPendingReviewCount(): Promise<void> {
    if (!caseId || !/^\d+$/.test(caseId)) {
      return;
    }

    try {
      const [suggestions, summaries] = await Promise.all([
        getCaseAISuggestions(Number(caseId)),
        getManagementSummaries(Number(caseId)),
      ]);

      setPendingReviewCount(
        [...suggestions, ...summaries].filter(
          (item) => item.status === "Pending",
        ).length,
      );
    } catch (requestError) {
      console.error(
        "Offene KI-Vorschläge konnten nicht gezählt werden:",
        requestError,
      );
      setPendingReviewCount(null);
    }
  }

  // Also reloads when the review view is opened or closed, so approvals and
  // rejections made there are reflected in the header badge.
  useEffect(() => {
    void loadPendingReviewCount();
  }, [caseId, reviewOpen]);

  // Automatic analysis after upload: header chip and the per-document chips
  // in Dokumente. When it finishes, the new suggestions and documents are
  // read without the page's loading state (no remount).
  const analysis = useCaseAnalysisStatus(
    caseId && /^\d+$/.test(caseId) ? Number(caseId) : null,
    () => {
      void loadPendingReviewCount();
      void loadDocuments(true);
    },
  );

  const [caseItem, setCaseItem] = useState<CaseItem | null>(null);
  const canEdit = Boolean(caseItem?.user_can_edit);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [timeline, setTimeline] = useState<TimelineEvent[]>([]);

  // Only the case itself blocks the page. Tasks, documents and the timeline
  // each have their own state, so one failed part only affects the views that
  // need it (each with its own retry).
  const [loading, setLoading] = useState(true);
  const [caseError, setCaseError] = useState<"" | "not_found" | "failed">("");
  const [tasksState, setTasksState] = useState<PartState>("loading");
  const [documentsState, setDocumentsState] = useState<PartState>("loading");
  const [timelineState, setTimelineState] = useState<PartState>("loading");

  const [editingCase, setEditingCase] = useState(false);
  const [savingCase, setSavingCase] = useState(false);
  const [editError, setEditError] = useState("");

  const [deletingCase, setDeletingCase] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  async function loadCaseDetail(): Promise<void> {
    if (!caseId || !/^\d+$/.test(caseId)) {
      setCaseError("not_found");
      setLoading(false);
      return;
    }

    setLoading(true);
    setCaseError("");

    const [
      caseResult,
      taskResult,
      documentResult,
      timelineResult,
    ] = await Promise.allSettled([
      api.get<CaseItem>(`/cases/${caseId}`),
      api.get<TaskItem[]>(`/cases/${caseId}/tasks`),
      api.get<DocumentItem[]>(`/cases/${caseId}/documents`),
      api.get<TimelineEvent[]>(`/cases/${caseId}/timeline`),
    ]);

    if (caseResult.status === "fulfilled") {
      setCaseItem(caseResult.value.data);
    } else {
      console.error(
        "Der Fall konnte nicht geladen werden:",
        caseResult.reason,
      );
      setCaseItem(null);
      setCaseError(
        (caseResult.reason as { response?: { status?: number } } | null)
          ?.response?.status === 404
          ? "not_found"
          : "failed",
      );
    }

    applyPart(taskResult, setTasks, setTasksState, "Die Aufgaben");
    applyPart(documentResult, setDocuments, setDocumentsState, "Die Dokumente");
    applyPart(timelineResult, setTimeline, setTimelineState, "Der Verlauf");

    setLoading(false);
  }

  // Loads one part of the case on its own, without the page's loading state,
  // so the page stays mounted. `silent`: a failed background refresh keeps the
  // current data instead of replacing it by the error note.
  async function loadPart<T>(
    path: string,
    setData: (data: T) => void,
    setState: (state: PartState) => void,
    label: string,
    silent: boolean,
  ): Promise<void> {
    if (!caseId || !/^\d+$/.test(caseId)) {
      return;
    }

    if (!silent) {
      setState("loading");
    }

    try {
      const response = await api.get<T>(`/cases/${caseId}/${path}`);

      setData(response.data);
      setState("ready");
    } catch (requestError) {
      console.error(`${label} konnten nicht geladen werden:`, requestError);

      if (!silent) {
        setState("error");
      }
    }
  }

  // The case alone, in the background (e.g. the Hauptfrist after a deadline
  // change); a failure keeps the current data.
  async function reloadCaseItem(): Promise<void> {
    if (!caseId || !/^\d+$/.test(caseId)) {
      return;
    }
    try {
      const response = await api.get<CaseItem>(`/cases/${caseId}`);
      setCaseItem(response.data);
    } catch (requestError) {
      console.error("Der Fall konnte nicht neu geladen werden:", requestError);
    }
  }

  function loadTasks(): Promise<void> {
    return loadPart("tasks", setTasks, setTasksState, "Die Aufgaben", false);
  }

  function loadDocuments(silent = false): Promise<void> {
    return loadPart(
      "documents",
      setDocuments,
      setDocumentsState,
      "Die Dokumente",
      silent,
    );
  }

  function loadTimeline(silent = true): Promise<void> {
    return loadPart(
      "timeline",
      setTimeline,
      setTimelineState,
      "Der Verlauf",
      silent,
    );
  }

  // Documents only, without the page's loading state: a draft review changes
  // the chosen document's role, a draft generation adds a document whose
  // processing status Entwurf erstellen polls; the page must stay mounted.
  function reloadDocuments(): Promise<void> {
    return loadDocuments(true);
  }

  function handleTaskCreated(task: TaskItem): void {
    setTasks((currentTasks) => [task, ...currentTasks]);
  }

  function handleTaskUpdated(task: TaskItem): void {
    setTasks((currentTasks) =>
      currentTasks.map((currentTask) =>
        currentTask.id === task.id ? task : currentTask,
      ),
    );
  }

  function handleTaskDeleted(taskId: number): void {
    setTasks((currentTasks) =>
      currentTasks.filter((task) => task.id !== taskId),
    );
  }

  async function deleteCase(): Promise<void> {
    if (!caseItem || deletingCase) {
      return;
    }

    try {
      setDeletingCase(true);
      setDeleteError("");

      await api.delete(`/cases/${caseItem.id}`);

      setShowDeleteModal(false);
      navigate("/cases", { replace: true });
    } catch (requestError: any) {
      console.error(
        "Fall konnte nicht gelöscht werden:",
        requestError,
      );

      const detail = requestError.response?.data?.detail;

      setDeleteError(
        typeof detail === "string"
          ? detail
          : "Der Fall konnte nicht gelöscht werden. Bitte versuchen Sie es erneut.",
      );
    } finally {
      setDeletingCase(false);
    }
  }

  async function saveCase(
    updatedValues: CaseUpdatePayload,
  ): Promise<void> {
    if (!caseItem) {
      return;
    }

    try {
      setSavingCase(true);
      setEditError("");

      const response = await api.patch<CaseItem>(
        `/cases/${caseItem.id}`,
        updatedValues,
      );

      setCaseItem(response.data);
      setEditingCase(false);

      await loadTimeline();
    } catch (requestError: any) {
      console.error(
        "Fallaktualisierung fehlgeschlagen:",
        requestError,
      );

      const detail = requestError.response?.data?.detail;

      if (typeof detail === "string") {
        setEditError(detail);
      } else if (Array.isArray(detail)) {
        const validationMessage = detail
          .map((item) => item?.msg)
          .filter(Boolean)
          .join("; ");

        setEditError(
          validationMessage ||
            "Der Fall konnte nicht aktualisiert werden.",
        );
      } else {
        setEditError(
          "Der Fall konnte nicht aktualisiert werden.",
        );
      }
    } finally {
      setSavingCase(false);
    }
  }

  useEffect(() => {
    void loadCaseDetail();
  }, [caseId]);

  if (caseId && !resolvedTab.canonical) {
    return <Navigate to={caseTabUrl(caseId, resolvedTab.tab)} replace />;
  }

  if (loading) {
    return (
      <div className="p-8 text-slate-500 xl:px-page-gutter">
        Falldetails werden geladen...
      </div>
    );
  }

  // Only a failed case request blocks the page. Technical details go to the
  // console, never to the user.
  if (caseError || !caseItem) {
    const notFound = caseError !== "failed";

    return (
      <div className="p-8 xl:px-page-gutter">
        <div
          role="alert"
          className="rounded-card border border-danger bg-danger-soft p-4 text-danger"
        >
          <p>
            {notFound
              ? "Dieser Fall existiert nicht oder wurde gelöscht."
              : "Der Fall konnte nicht geladen werden."}
          </p>
          {!notFound && (
            <button
              type="button"
              onClick={() => void loadCaseDetail()}
              className="mt-2 text-sm font-semibold underline"
            >
              Erneut versuchen
            </button>
          )}
        </div>

        <Link
          to="/cases"
          className="mt-4 inline-block text-sm font-medium text-slate-600 hover:text-slate-950"
        >
          ← Zurück zu Meine Fälle
        </Link>
      </div>
    );
  }

  const partNote = {
    tasks: (
      <PartLoadError
        message={PART_ERROR.tasks}
        onRetry={() => void loadTasks()}
        retrying={tasksState === "loading"}
      />
    ),
    documents: (
      <PartLoadError
        message={PART_ERROR.documents}
        onRetry={() => void loadDocuments()}
        retrying={documentsState === "loading"}
      />
    ),
    timeline: (
      <PartLoadError
        message={PART_ERROR.timeline}
        onRetry={() => void loadTimeline(false)}
        retrying={timelineState === "loading"}
      />
    ),
  };
  // A part that failed (or is being retried after a failure) shows its note.
  const tasksMissing = tasksState !== "ready";
  const documentsMissing = documentsState !== "ready";
  const timelineMissing = timelineState !== "ready";

  const caseHeading = caseItem.company
    ? `${caseItem.company} · ${caseItem.title}`
    : caseItem.title;

  return (
    <div className="p-8 xl:px-page-gutter xl:pt-5">
      <header>
        {/* Breadcrumb left, actions right, so the title below has the full
            width (CF-0007: beside the actions it was squeezed to half). */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <nav aria-label="Brotkrumenpfad">
            <ol className="flex flex-wrap items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.08em] text-muted">
              <li>
                <Link to="/cases" className="hover:text-brand">
                  Meine Fälle
                </Link>
              </li>
              <li aria-hidden="true">/</li>
              <li aria-current="page">
                {formatCaseNumber(caseItem.id)}
              </li>
            </ol>
          </nav>

          <div className="flex flex-wrap items-center gap-3">
          <AnalysisStatusChip status={analysis.status} />

          <Link
            to={caseTabUrl(caseItem.id, "review")}
            state={navigationState}
            aria-label={
              pendingReviewCount
                ? `KI-Vorschläge prüfen (${pendingReviewCount} offen)`
                : undefined
            }
            className="inline-flex items-center gap-2 rounded-xl border border-brand-soft bg-brand-soft px-4 py-2 text-sm font-semibold text-brand hover:border-brand"
          >
            KI-Vorschläge prüfen
            {pendingReviewCount ? (
              <span className="rounded-full bg-brand px-2 py-0.5 text-xs font-bold text-white">
                {pendingReviewCount}
              </span>
            ) : null}
          </Link>

          {canEdit && (
          <button
            type="button"
            onClick={() => {
              setEditError("");
              setEditingCase(true);
            }}
            className="rounded-xl border border-slate-300 bg-white px-5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Fall bearbeiten
          </button>
          )}

          {isManager && (
          <button
            type="button"
            onClick={() => {
              setDeleteError("");
              setShowDeleteModal(true);
            }}
            className="rounded-xl border border-red-300 bg-red-50 px-5 py-2 text-sm font-semibold text-red-700 hover:bg-red-100"
          >
            Fall löschen
          </button>
          )}
          </div>
        </div>

        {/* Full width; long real titles are cut to two lines (full text in
            the title attribute). */}
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-x-8 gap-y-2">
          <h1
            title={caseHeading}
            className="line-clamp-2 min-w-0 break-words text-page-title font-bold text-ink"
          >
            {caseHeading}
          </h1>

          <StatusBadge value={caseItem.status} />
        </div>

        {caseItem.department && (
          <p className="mt-1 text-sm text-muted">
            {caseItem.department}
          </p>
        )}
      </header>

      <div className="mt-8 border-b border-line pb-1.5">
        <nav
          aria-label="Fallbereiche"
          className="flex flex-wrap gap-2 xl:justify-between"
        >
          {CASE_TAB_BAR.map(({ tab, label }) => (
            <TabButton
              key={tab}
              label={label}
              active={activeTab === tab}
              onClick={() => openTab(tab)}
            />
          ))}
        </nav>
      </div>

      {!activeTabInBar && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-ink">
            {activeTab === "review" ? "KI-Vorschläge prüfen" : "Verlauf"}
          </h2>

          <Link
            to={caseTabUrl(caseItem.id, returnTab)}
            className="text-sm font-semibold text-brand hover:underline"
          >
            Schließen
          </Link>
        </div>
      )}

      <div className="mt-6">
        {activeTab === "overview" && (
          <OverviewTab
            caseItem={caseItem}
            tasks={tasks}
            documents={documents}
            timeline={timeline}
            tasksNote={tasksMissing ? partNote.tasks : null}
            documentsNote={documentsMissing ? partNote.documents : null}
            timelineNote={timelineMissing ? partNote.timeline : null}
            canEdit={canEdit}
            isManager={isManager}
            onEditCase={() => {
              setEditError("");
              setEditingCase(true);
            }}
            onRiskConfirmed={(updatedCase) => {
              setCaseItem(updatedCase);
              void loadTimeline();
            }}
          />
        )}

        {activeTab === "facts" && (
          <SachverhaltTab
            caseItem={caseItem}
            tasks={tasks}
            tasksNote={tasksMissing ? partNote.tasks : null}
            canEdit={canEdit}
          />
        )}

        {activeTab === "todo" && tasksMissing && partNote.tasks}

        {activeTab === "todo" && !tasksMissing && (
          <TodoTab
            caseId={caseItem.id}
            documents={documents}
            tasks={tasks}
            canEdit={canEdit}
            onTaskCreated={handleTaskCreated}
            onTaskUpdated={handleTaskUpdated}
            onTaskDeleted={handleTaskDeleted}
            refreshHistory={() => loadTimeline()}
            onOpenAI={() => openTab("review")}
            isManager={isManager}
            onDeadlinesChanged={() => {
              void reloadCaseItem();
              void loadTimeline();
            }}
            deadlinePrefill={deadlinePrefill}
            onDeadlinePrefillDone={() => setDeadlinePrefill(null)}
          />
        )}

        {activeTab === "risks" && <RisksTab caseId={caseItem.id} canEdit={canEdit} />}

        {documentsMissing &&
          (activeTab === "documents" ||
            activeTab === "draft_review" ||
            activeTab === "review") &&
          partNote.documents}

        {activeTab === "activity" && timelineMissing && partNote.timeline}

        {activeTab === "documents" && !documentsMissing && (
          <DocumentsTab
            caseId={caseItem.id}
            documents={documents}
            reload={loadCaseDetail}
            canEdit={canEdit}
            isManager={isManager}
            analysisStates={analysis.documentStates}
            onAnalysisChanged={async () => {
              await analysis.reload();
              void loadPendingReviewCount();
            }}
          />
        )}

        {activeTab === "draft_review" && !documentsMissing && (
          <DraftReviewTab
            caseItem={caseItem}
            documents={documents}
            canEdit={canEdit}
            onDocumentsChanged={reloadDocuments}
          />
        )}

        {/* Rendered even without documents: the Grundlage card shows the note. */}
        {activeTab === "draft_create" && (
          <DraftCreateTab
            caseItem={caseItem}
            documents={documents}
            documentsNote={documentsMissing ? partNote.documents : null}
            canEdit={canEdit}
            onDocumentsChanged={reloadDocuments}
          />
        )}

        {activeTab === "activity" && !timelineMissing && (
          <TimelineTab
            caseId={caseItem.id}
            events={timeline}
            canEdit={canEdit}
            onEventAdded={(event) =>
              setTimeline((currentEvents) => [
                event,
                ...currentEvents,
              ])
            }
          />
        )}

        {activeTab === "assistant" && (
          <CaseAssistant caseId={caseItem.id} />
        )}

        {activeTab === "review" && !documentsMissing && (
          <KITab
            caseItem={caseItem}
            documents={documents}
            canEdit={canEdit}
            isManager={isManager}
            onCaseChanged={async () => {
              await loadCaseDetail();
              void loadPendingReviewCount();
            }}
            onOpenDeadlines={() => openTab("todo")}
            onCreateDeadline={(prefill) => {
              setDeadlinePrefill(prefill);
              openTab("todo");
            }}
          />
        )}
      </div>

      {editingCase && (
        <EditCaseModal
          caseItem={caseItem}
          saving={savingCase}
          error={editError}
          onCancel={() => {
            if (!savingCase) {
              setEditingCase(false);
            }
          }}
          onSave={saveCase}
        />
      )}

      {showDeleteModal && (
        <DeleteCaseModal
          caseTitle={caseItem.title}
          deleting={deletingCase}
          error={deleteError}
          onCancel={() => {
            if (!deletingCase) {
              setDeleteError("");
              setShowDeleteModal(false);
            }
          }}
          onConfirm={deleteCase}
        />
      )}
    </div>
  );
}