// GET /monitoring/document-processing (managers only).
// Mirrors backend/app/schemas.py: DocumentProcessingMonitoring.

/** Documents uploaded in the last `days` days, by their current status. */
export interface ProcessingRateWindow {
  days: number;
  uploaded: number;
  /** Ready + Partial + Failed */
  finished: number;
  in_progress: number;
  partial: number;
  failed: number;
  /** partial / finished; null if nothing finished */
  partial_rate: number | null;
  failed_rate: number | null;
}

export interface StuckProcessingJob {
  job_id: number;
  document_id: number;
  case_id: number | null;
  reason: "lease_expired" | "waiting";
  status: string;
  attempts: number;
  /** Lease expiry, or the time the job became due. */
  since: string;
  minutes: number;
}

export interface StuckProcessingJobs {
  waiting_threshold_minutes: number;
  lease_minutes: number;
  total: number;
  items: StuckProcessingJob[];
}

/** Upload to processed_at of Ready/Partial documents, including queue wait. */
export interface ProcessingTurnaround {
  days: number;
  count: number;
  median_seconds: number | null;
  p90_seconds: number | null;
}

export interface DocumentProcessingMonitoring {
  generated_at: string;
  documents_by_status: Record<string, number>;
  jobs_by_status: Record<string, number>;
  rates: ProcessingRateWindow[];
  stuck_jobs: StuckProcessingJobs;
  turnaround: ProcessingTurnaround;
}
