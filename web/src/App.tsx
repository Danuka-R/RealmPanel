import { Navigate, Outlet, Route, BrowserRouter, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppShell, Brand } from './components/Layout';
import { ConfirmProvider, Spinner, ToastProvider } from './ui';
import { SetupPage } from './pages/SetupPage';
import { LoginPage } from './pages/LoginPage';
import { ServersPage } from './pages/ServersPage';
import { CreateServerPage } from './pages/CreateServerPage';
import { ServerPage } from './pages/server/ServerPage';
import { AccountPage } from './pages/AccountPage';
import { AdminPage } from './pages/AdminPage';
import { NotFoundPage } from './pages/NotFoundPage';

function FullScreenLoader({ label }: { label: string }) {
  return (
    <div className="splash" role="status" aria-live="polite">
      <Brand />
      <div className="splash-loader">
        <Spinner size={18} />
        <span className="muted">{label}</span>
      </div>
    </div>
  );
}

/** Routes that require a signed-in user (and completed setup). */
function RequireAuth() {
  const { user, loading, needsSetup } = useAuth();
  const location = useLocation();
  if (loading) return <FullScreenLoader label="Checking your session…" />;
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (!user) {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from: from === '/' ? '/' : from }} />;
  }
  return <Outlet />;
}

function SetupRoute() {
  const { user, loading, needsSetup } = useAuth();
  if (loading) return <FullScreenLoader label="Loading…" />;
  if (!needsSetup && user) return <Navigate to="/" replace />;
  if (!needsSetup && !user) return <Navigate to="/login" replace />;
  return <SetupPage />;
}

function LoginRoute() {
  const { user, loading, needsSetup } = useAuth();
  if (loading) return <FullScreenLoader label="Loading…" />;
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (user) return <Navigate to="/" replace />;
  return <LoginPage />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AuthProvider>
          <ToastProvider>
            <ConfirmProvider>
              <Routes>
                <Route path="/setup" element={<SetupRoute />} />
                <Route path="/login" element={<LoginRoute />} />
                <Route element={<RequireAuth />}>
                  <Route element={<AppShell />}>
                    <Route index element={<ServersPage />} />
                    <Route path="servers/new" element={<CreateServerPage />} />
                    <Route path="servers/:id" element={<ServerPage />} />
                    <Route path="account" element={<AccountPage />} />
                    <Route path="admin" element={<AdminPage />} />
                    <Route path="*" element={<NotFoundPage />} />
                  </Route>
                </Route>
              </Routes>
            </ConfirmProvider>
          </ToastProvider>
        </AuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
