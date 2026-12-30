import type { ReactNode } from 'react';

export interface ModalProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly onClose?: () => void;
  readonly testId?: string;
}

export function Modal({ title, children, footer, size = 'md', onClose, testId }: ModalProps): React.JSX.Element {
  return (
    <div className="nt-modal-backdrop" role="presentation">
      <div className={`nt-modal nt-modal--${size}`} role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
        <header className="nt-modal__header">
          <h2 className="nt-modal__title">{title}</h2>
          {onClose ? (
            <button type="button" className="nt-modal__close" aria-label="Tutup" onClick={onClose}>
              ×
            </button>
          ) : null}
        </header>
        <div className="nt-modal__body">{children}</div>
        {footer ? <footer className="nt-modal__footer">{footer}</footer> : null}
      </div>
    </div>
  );
}
