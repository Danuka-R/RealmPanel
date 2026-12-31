import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';
import { Brand } from './Layout';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches unexpected render errors and shows a readable message with a reload button
 * instead of leaving the whole page blank.
 *
 * It deliberately does not use ToastProvider, AuthProvider or any other context so it
 * still works when one of those providers is the thing that failed.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('RealmPanel UI error:', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <div className="auth-page">
        <div className="auth-card auth-card-wide" role="alert">
          <div className="auth-brand">
            <Brand />
          </div>
          <div className="auth-heading">
            <span className="auth-icon auth-icon-danger" aria-hidden="true">
              <AlertTriangle size={22} />
            </span>
            <div>
              <h1>Something went wrong</h1>
              <p className="muted">
                The panel hit an unexpected error while showing this page. Your Minecraft servers keep running in the background — reload the page to try again.
              </p>
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={() => window.location.reload()}>
            <RotateCw size={16} />
            Reload panel
          </button>
        </div>
      </div>
    );
  }
}
