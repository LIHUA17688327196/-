import { useEffect } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { useApp, type Toast } from '../store';

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useApp((state) => state.dismissToast);
  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(toast.id), toast.kind === 'error' ? 6500 : 4500);
    return () => window.clearTimeout(timer);
  }, [dismiss, toast.id, toast.kind]);

  const Icon = toast.kind === 'success' ? CircleCheck : toast.kind === 'error' ? CircleAlert : Info;
  return (
    <div className={`toast toast--${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      <Icon size={17} aria-hidden="true" className="toast__icon" />
      <span className="toast__message">{toast.message}</span>
      <button type="button" className="toast__close" aria-label="关闭提示" onClick={() => dismiss(toast.id)}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((state) => state.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toasts" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
