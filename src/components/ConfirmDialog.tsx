import { useEffect, useRef } from 'react';
import { TriangleAlert, X } from 'lucide-react';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'primary',
  busy = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby="confirm-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) onClose();
      }}
    >
      {open ? (
        <div className="confirm-dialog__panel">
          <div className="confirm-dialog__head">
            <span className={`confirm-dialog__icon confirm-dialog__icon--${tone}`}>
              <TriangleAlert size={18} aria-hidden="true" />
            </span>
            <h2 id="confirm-dialog-title">{title}</h2>
            <button type="button" className="icon-button icon-button--quiet" onClick={onClose} aria-label="关闭确认框" disabled={busy}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="confirm-dialog__body">{children}</div>
          <div className="confirm-dialog__actions">
            <button type="button" className="button button--ghost" onClick={onClose} disabled={busy}>
              {cancelLabel}
            </button>
            <button
              type="button"
              className={`button ${tone === 'danger' ? 'button--danger' : 'button--primary'}`}
              onClick={onConfirm}
              disabled={busy}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
