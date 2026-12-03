import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

/**
 * Reads a numeric id from the URL once, when the component mounts, and then
 * removes the parameter from the URL (replace: no new history entry; other
 * parameters and the router state are kept). A reload therefore finds
 * nothing. The id stays in state for the caller. Only a positive integer
 * counts; anything else is null (and is removed as well).
 *
 * Used by the loop between Entwurf erstellen (?aus_pruefung) and
 * Schriftsatz prüfen (?entwurf).
 */
export function useOnceSearchParam(name: string): number | null {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const [value] = useState<number | null>(() => {
    const raw = searchParams.get(name);
    if (raw === null || !/^\d+$/.test(raw)) return null;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  });

  useEffect(() => {
    if (!searchParams.has(name)) return;
    const next = new URLSearchParams(searchParams);
    next.delete(name);
    setSearchParams(next, { replace: true, state: location.state });
  }, [name, searchParams, setSearchParams, location.state]);

  return value;
}
