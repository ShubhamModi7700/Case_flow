import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

import {
  AnalysisStatusChip,
  analysisStatusChip,
  useCaseAnalysisStatus,
} from "../src/components/case-detail/analysisStatus";
import { POLL_INTERVAL_MS, POLL_MAX_READS } from "../src/components/case-detail/useDocumentPolling";
import { getCaseAnalysisStatus } from "../src/services/ai";
import type { CaseAnalysisStatus } from "../src/types";

// Automatic analysis after upload: the header chip and its polling of
// GET /cases/:id/analysis-status (docs/plan.md, "Automatische Analyse nach Upload").

vi.mock("../src/services/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/ai")>()),
  getCaseAnalysisStatus: vi.fn(),
}));

const RUNNING: CaseAnalysisStatus = {
  case_status: "running",
  finished_at: null,
  documents: [{ document_id: 1, status: "done" }, { document_id: 2, status: "pending" }],
};
const DONE: CaseAnalysisStatus = {
  case_status: "done",
  finished_at: "2026-12-04T09:30:00Z",
  documents: [{ document_id: 1, status: "done" }, { document_id: 2, status: "done" }],
};
const FAILED: CaseAnalysisStatus = {
  case_status: "failed",
  finished_at: null,
  documents: [{ document_id: 1, status: "failed" }],
};

describe("header chip", () => {
  afterEach(cleanup);

  it("shows running, done with the Berlin time, and failed", () => {
    expect(analysisStatusChip(RUNNING)?.label).toBe("Automatische Analyse läuft");
    expect(analysisStatusChip(DONE)?.label).toBe("Automatische Analyse abgeschlossen · 04.12.2026, 10:30");
    expect(analysisStatusChip(FAILED)?.label).toBe("Automatische Fallanalyse fehlgeschlagen");
  });

  it("counts a pending document as running even before the case refresh is due", () => {
    expect(
      analysisStatusChip({ case_status: null, finished_at: null, documents: [{ document_id: 1, status: "pending" }] })
        ?.label,
    ).toBe("Automatische Analyse läuft");
  });

  it("shows nothing for a case without automatic analysis or before the status is read", () => {
    expect(analysisStatusChip({ case_status: null, finished_at: null, documents: [] })).toBeNull();
    expect(analysisStatusChip(null)).toBeNull();
    render(<AnalysisStatusChip status={null} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("uses the colours of the existing status chips", () => {
    render(<AnalysisStatusChip status={FAILED} />);
    expect(screen.getByRole("status").className).toContain("bg-danger-soft text-danger");
  });
});

function Probe({ onFinished }: { onFinished: () => void }) {
  const { status, documentStates } = useCaseAnalysisStatus(1, onFinished);
  return (
    <div>
      <AnalysisStatusChip status={status} />
      <span data-testid="states">{JSON.stringify(documentStates)}</span>
    </div>
  );
}

describe("polling", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    vi.mocked(getCaseAnalysisStatus).mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  async function flush() {
    await act(async () => {
      await Promise.resolve();
    });
  }

  it("re-reads while running, stops once done and reports the end once", async () => {
    vi.mocked(getCaseAnalysisStatus)
      .mockResolvedValueOnce(RUNNING)
      .mockResolvedValueOnce(RUNNING)
      .mockResolvedValue(DONE);
    const onFinished = vi.fn();
    render(<Probe onFinished={onFinished} />);
    await flush();
    expect(screen.getByRole("status").textContent).toBe("Automatische Analyse läuft");
    expect(screen.getByTestId("states").textContent).toBe('{"1":"done","2":"pending"}');
    expect(getCaseAnalysisStatus).toHaveBeenCalledWith(1);

    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS));
    await flush();
    expect(onFinished).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS));
    await flush();
    expect(screen.getByRole("status").textContent).toMatch(/^Automatische Analyse abgeschlossen/);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(getCaseAnalysisStatus).toHaveBeenCalledTimes(3);

    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 10));
    await flush();
    expect(getCaseAnalysisStatus).toHaveBeenCalledTimes(3);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("does not poll a finished or never analysed case", async () => {
    vi.mocked(getCaseAnalysisStatus).mockResolvedValue(DONE);
    const onFinished = vi.fn();
    render(<Probe onFinished={onFinished} />);
    await flush();

    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * 5));
    await flush();
    expect(getCaseAnalysisStatus).toHaveBeenCalledTimes(1);
    expect(onFinished).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops after 3 minutes when the analysis does not finish", async () => {
    vi.mocked(getCaseAnalysisStatus).mockResolvedValue(RUNNING);
    render(<Probe onFinished={vi.fn()} />);
    await flush();

    act(() => vi.advanceTimersByTime(POLL_INTERVAL_MS * (POLL_MAX_READS + 10)));
    await flush();
    expect(getCaseAnalysisStatus).toHaveBeenCalledTimes(1 + POLL_MAX_READS);
  });
});
