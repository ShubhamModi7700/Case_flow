import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { screen } from "@testing-library/react";

/**
 * Renders the router location for URL assertions: path + search, the router
 * state, the last navigation type and a back button (to check that a
 * parameter was removed with replace, not with a new history entry).
 */
export function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="probe-url">{`${location.pathname}${location.search}`}</output>
      <output data-testid="probe-state">{JSON.stringify(location.state ?? null)}</output>
      <output data-testid="probe-navigation">{navigationType}</output>
      <button type="button" data-testid="probe-back" onClick={() => navigate(-1)}>
        back
      </button>
    </div>
  );
}

export function probedUrl(): string {
  return screen.getByTestId("probe-url").textContent ?? "";
}

export function probedState(): string {
  return screen.getByTestId("probe-state").textContent ?? "";
}

export function probedNavigation(): string {
  return screen.getByTestId("probe-navigation").textContent ?? "";
}
