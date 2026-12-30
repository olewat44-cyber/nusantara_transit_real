import { Component, Fragment } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Button } from '../ui/components/Button';
import { STR } from '../ui/strings.id';

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly label: string;
  readonly onReset?: () => void;
  /** Bila diisi: fallback tampil sebagai kartu modal terpusat + tombol Tutup menutup panel. */
  readonly onDismiss?: () => void;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
  readonly retryKey: number;
}

/** React Error Boundary wajib membungkus peta dan panel. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '', retryKey: 0 };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
      retryKey: 0,
    };
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.state.hasError && typeof this.props.onDismiss === 'function') {
      this.handleDismiss();
    }
  };

  componentDidMount(): void {
    window.addEventListener('keydown', this.onKeyDown);
  }

  componentWillUnmount(): void {
    window.removeEventListener('keydown', this.onKeyDown);
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    if (import.meta.env.DEV) {
      console.error(`[ErrorBoundary:${this.props.label}]`, _error, _info);
    }
  }

  private handleRetry = (): void => {
    // Naikkan retryKey agar subtree di-remount (sub-state UI lokal ikut direset).
    this.setState((prev) => ({
      hasError: false,
      message: '',
      retryKey: prev.retryKey + 1,
    }));
    this.props.onReset?.();
  };

  private handleDismiss = (): void => {
    this.setState((prev) => ({ hasError: false, message: '', retryKey: prev.retryKey + 1 }));
    this.props.onDismiss?.();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      const panel = typeof this.props.onDismiss === 'function';
      return (
        <div
          className={`nt-error-boundary${panel ? ' nt-error-boundary--panel' : ''}`}
          role="alert"
          data-testid="error-boundary"
        >
          <h2>{STR.errorBoundaryTitle}</h2>
          <p>{STR.errorBoundaryBody}</p>
          <p className="nt-text--muted">
            {this.props.label}: {this.state.message}
          </p>
          <div className="nt-error-boundary__actions">
            <Button variant="primary" onClick={this.handleRetry} data-testid="error-boundary-retry">
              {STR.errorBoundaryRetry}
            </Button>
            {panel ? (
              <Button variant="ghost" onClick={this.handleDismiss} data-testid="error-boundary-close">
                {STR.trainInfoClose}
              </Button>
            ) : null}
          </div>
        </div>
      );
    }
    return <Fragment key={this.state.retryKey}>{this.props.children}</Fragment>;
  }
}
