import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useNavigate,
} from "react-router-dom";

import {
  AuthProvider,
  useAuth,
} from "./AuthContext";
import ProtectedRoute from "./ProtectedRoute";
import { CASE_DETAIL_ROUTE } from "./components/case-detail/caseTabs";
import Sidebar from "./components/shell/Sidebar";
import TopBar from "./components/shell/TopBar";

import CaseDetail from "./pages/CaseDetail";
import CaseList from "./pages/CaseList";
import CreateCase from "./pages/CreateCase";
import DocumentsPage from "./pages/DocumentsPage";
import Login from "./pages/Login";
import ProcessingMonitoringPage from "./pages/ProcessingMonitoringPage";
import TodayPage from "./pages/TodayPage";
import Users from "./pages/Users";
import WeekPage from "./pages/WeekPage";

// Application frame from the UX simulation V5.2 (pages 1-4): top bar with
// logo, case search and user menu; sidebar card with the main navigation.
// Sizes and colours are the design tokens in index.css.
function ApplicationLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout(): Promise<void> {
    await logout();

    navigate("/login", {
      replace: true,
    });
  }

  return (
    <div className="min-h-screen bg-canvas">
      <a
        href="#inhalt"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-surface focus:px-4 focus:py-2 focus:font-semibold focus:text-brand focus:shadow-lg"
      >
        Zum Inhalt springen
      </a>

      <TopBar
        fullName={user?.full_name ?? ""}
        email={user?.email ?? ""}
        role={user?.role ?? "Viewer"}
        onLogout={() => {
          void handleLogout();
        }}
      />

      <div className="flex items-start pl-4 xl:pl-[23px]">
        <aside className="sticky top-[calc(var(--spacing-topbar)+16px)] mt-4 h-[calc(100vh-var(--spacing-topbar)-32px)] w-sidebar-narrow shrink-0 xl:top-[calc(var(--spacing-topbar)+21px)] xl:mt-[21px] xl:h-[calc(100vh-var(--spacing-topbar)-44px)] xl:w-sidebar">
          <Sidebar isManager={user?.role === "Manager"} />
        </aside>

        {/* No padding here: every page brings its own p-8. The wrapper caps
            every page at --spacing-page-max, left-aligned (no mx-auto). */}
        <main
          id="inhalt"
          tabIndex={-1}
          className="min-w-0 flex-1 focus:outline-none"
        >
          <div className="max-w-page-max">
            <Routes>
              <Route
                path="/"
                element={<TodayPage />}
              />

              <Route
                path="/woche"
                element={<WeekPage />}
              />

              <Route
                path="/cases"
                element={<CaseList />}
              />

              <Route
                path="/cases/new"
                element={<CreateCase />}
              />

              <Route
                path={CASE_DETAIL_ROUTE}
                element={<CaseDetail />}
              />

              <Route
                path="/documents"
                element={<DocumentsPage />}
              />

              {user?.role === "Manager" && (
                <Route
                  path="/users"
                  element={<Users />}
                />
              )}

              {user?.role === "Manager" && (
                <Route
                  path="/einstellungen"
                  element={<Navigate to="/users" replace />}
                />
              )}

              {/* For every role: the page itself shows "Managerzugriff ist
                  erforderlich" to non-managers. */}
              <Route
                path="/einstellungen/verarbeitung"
                element={<ProcessingMonitoringPage />}
              />
            </Routes>
          </div>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route
            path="/login"
            element={<Login />}
          />

          <Route
            path="/*"
            element={
              <ProtectedRoute>
                <ApplicationLayout />
              </ProtectedRoute>
            }
          />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}