import { useEffect, useRef, useState } from "react";

// Polling of the case's documents (Entwurf erstellen) and of the automatic
// analysis status (case header). GET requests only.

export const POLL_INTERVAL_MS = 5_000;
/** 3 minutes. */
export const POLL_MAX_READS = 36;

/**
 * Re-reads (GET only) every 5 s while `active`, at most 3 minutes.
 * `timedOut` is true once the limit is reached.
 */
export function useDocumentPolling(active: boolean, reload: () => void | Promise<void>): boolean {
  const [timedOut, setTimedOut] = useState(false);
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });
  useEffect(() => {
    if (!active) return;
    setTimedOut(false);
    let reads = 0;
    const timer = window.setInterval(() => {
      reads += 1;
      void reloadRef.current();
      if (reads >= POLL_MAX_READS) {
        window.clearInterval(timer);
        setTimedOut(true);
      }
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active]);
  return active && timedOut;
}
