import { useEffect } from 'react';

export interface ToastItem {
  readonly id: number;
  readonly kind: 'info' | 'success' | 'warning' | 'error';
  readonly text: string;
  readonly count?: number;
}

export interface ToastAreaProps {
  readonly toasts: ReadonlyArray<ToastItem>;
  readonly onDismiss: (id: number) => void;
}

const TOAST_DURATION_MS = 4500;

function ToastCard({ toast, onDismiss }: { readonly toast: ToastItem; readonly onDismiss: (id: number) => void }): React.JSX.Element {
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(toast.id), TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [toast.id, onDismiss]);

  return (
    <div className={`nt-toast nt-toast--${toast.kind}`} role="status">
      <span className="nt-toast__text">
        {toast.text}
        {(toast.count ?? 1) > 1 ? ` ×${toast.count}` : ''}
      </span>
      <button type="button" className="nt-toast__close" aria-label="Tutup notifikasi" onClick={() => onDismiss(toast.id)}>
        ×
      </button>
    </div>
  );
}

export function ToastArea({ toasts, onDismiss }: ToastAreaProps): React.JSX.Element {
  return (
    <div className="nt-toast-area" aria-live="polite">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
