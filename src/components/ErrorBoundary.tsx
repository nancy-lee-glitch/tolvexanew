import React, { type ReactNode } from 'react';
import { getBrandSnapshot } from '../utils/brand.ts';
import { captureFrontendException } from '../utils/monitoring.ts';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  panelName?: string;
  variant?: 'panel' | 'root';
  resetKey?: string | number | boolean;
  onReset?: () => void;
  onClose?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<Props, State> {
  override state: State = {
    hasError: false,
    error: null,
    componentStack: '',
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error, copied: false };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    const { siteName } = getBrandSnapshot();
    const label = this.props.panelName || this.props.fallbackTitle || 'Component';
    console.error(`[${siteName} Error Boundary: ${label}]`, error, errorInfo);
    captureFrontendException(error, {
      panelName: label,
      componentStack: errorInfo?.componentStack || undefined,
    });
    if (errorInfo?.componentStack) {
      this.setState({ componentStack: errorInfo.componentStack });
    }
  }

  override componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null, componentStack: '', copied: false });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null, componentStack: '', copied: false });
    this.props.onReset?.();
  };

  handleRootReload = () => {
    this.setState({ hasError: false, error: null, componentStack: '', copied: false });
    this.props.onReset?.();
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      try {
        window.location.reload();
      } catch {
        // Ignore reload errors in restricted test environments
      }
    }
  };

  handleCopyDetails = async () => {
    const { siteName } = getBrandSnapshot();
    const err = this.state.error;
    const details = [
      `${siteName} Error Report`,
      `Time: ${new Date().toISOString()}`,
      `Area: ${this.props.panelName || this.props.fallbackTitle || 'Root Application'}`,
      `Message: ${err?.message || 'Unknown error'}`,
      err?.stack ? `\nStack:\n${err.stack}` : '',
      this.state.componentStack ? `\nComponent Stack:${this.state.componentStack}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(details);
        this.setState({ copied: true });
        return;
      }
    } catch {
      // Fallback below
    }

    if (typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = details;
        ta.setAttribute('readonly', 'true');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        this.setState({ copied: true });
      } catch {
        // Ignore clipboard unavailability
      }
    }
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { siteName } = getBrandSnapshot();
    const variant = this.props.variant ?? 'panel';

    if (variant === 'root') {
      const errorMessage =
        this.state.error?.message?.trim() || 'An unexpected rendering error stopped this page.';
      return (
        <div
          role="alert"
          data-testid="root-error-boundary"
          className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4 font-mono"
        >
          <div className="max-w-md w-full bg-slate-900 border border-rose-500/40 rounded-2xl p-6 text-center space-y-4 shadow-2xl">
            <div className="w-12 h-12 mx-auto rounded-full bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
            </div>
            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-widest text-slate-400 font-bold">
                {siteName}
              </div>
              <h1 className="text-white font-bold text-base">
                {this.props.fallbackTitle || 'Application could not render'}
              </h1>
              <p className="font-sans text-xs text-rose-200 bg-rose-950/30 border border-rose-500/30 rounded-xl px-3 py-2 break-words">
                {errorMessage}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleRootReload}
                data-testid="root-error-reload"
                className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                Reload
              </button>
              <button
                type="button"
                onClick={this.handleCopyDetails}
                data-testid="root-error-copy"
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                {this.state.copied ? 'Copied!' : 'Copy error details'}
              </button>
            </div>
          </div>
        </div>
      );
    }

    const panelBody = (
      <div
        role="alert"
        data-testid="panel-error-boundary"
        className="bg-slate-900 border border-rose-500/30 rounded-2xl p-4 sm:p-5 text-center space-y-3 my-2 font-mono shadow-lg"
      >
        {this.props.panelName && (
          <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
            {this.props.panelName}
          </div>
        )}
        <p className="font-sans text-sm font-semibold text-white">
          This panel could not load.{' '}
          <button
            type="button"
            onClick={this.handleRetry}
            data-testid="panel-error-retry"
            className="ml-1 inline-flex items-center px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-mono font-bold text-xs transition cursor-pointer"
          >
            Retry
          </button>
        </p>
        {this.props.onClose && (
          <div>
            <button
              type="button"
              onClick={this.props.onClose}
              className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold transition cursor-pointer"
            >
              Close
            </button>
          </div>
        )}
      </div>
    );

    if (this.props.onClose) {
      return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-sm">
          <div className="w-full max-w-md">{panelBody}</div>
        </div>
      );
    }

    return panelBody;
  }
}

export const PanelErrorBoundary = ErrorBoundary;
