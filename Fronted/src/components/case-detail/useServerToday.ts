import { useEffect, useState } from "react";

import { api } from "../../api";
import type { DashboardTodayData } from "../../types/dashboard";

/**
 * Server date (Europe/Berlin) from GET /dashboard/today. Null until known or
 * if the request fails; callers then mark nothing as overdue. The browser
 * clock is never used.
 */
export function useServerToday(): string | null {
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api
      .get<DashboardTodayData>("/dashboard/today", {
        params: { limit: 1 },
      })
      .then((response) => {
        if (active) setToday(response.data.today);
      })
      .catch((requestError: unknown) => {
        console.error(
          "Serverdatum konnte nicht geladen werden:",
          requestError,
        );
      });
    return () => {
      active = false;
    };
  }, []);
  return today;
}
