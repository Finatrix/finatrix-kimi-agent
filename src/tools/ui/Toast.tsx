import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

/**
 * On-brand toast — a React port of the original `fxNotify`. Same visual style
 * (see .fx-toast in tools.css). Confirmations leave after ~3.2s; an error stays
 * for 10s and has a Dismiss button, so it can be read and closed at the
 * reader's own pace (WCAG 2.2.1).
 */

/** How long each kind stays before it starts to leave. */
export const TOAST_MS = { info: 3200, ok: 3200, error: 10_000 } as const;
const LEAVE_MS = 320;

export type ToastKind = 'info' | 'error' | 'ok';
interface ToastItem { id: number; msg: string; kind: ToastKind; leaving: boolean; }

interface ToastCtx {
  notify: (msg: string, kind?: ToastKind) => void;
}

const Ctx = createContext<ToastCtx | undefined>(undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    timers.current.push(
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), LEAVE_MS)
    );
  }, []);

  const notify = useCallback((msg: string, kind: ToastKind = 'info') => {
    const id = ++seq.current;
    setToasts((prev) => [...prev, { id, msg, kind, leaving: false }]);
    timers.current.push(setTimeout(() => dismiss(id), TOAST_MS[kind]));
  }, [dismiss]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  return (
    <Ctx.Provider value={{ notify }}>
      {children}
      <div className="fx-toast-wrap" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`fx-toast ${t.kind === 'error' ? 'err' : t.kind === 'ok' ? 'ok' : ''} ${
              t.leaving ? '' : 'show'
            }`}
          >
            <span className="ti" aria-hidden="true">
              {t.kind === 'error' ? '!' : t.kind === 'ok' ? '✓' : 'i'}
            </span>
            <span>{t.msg}</span>
            {t.kind === 'error' && (
              <button type="button" className="fx-toast-x" aria-label="Dismiss message" onClick={() => dismiss(t.id)}>
                <span aria-hidden="true">×</span>
              </button>
            )}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast(): ToastCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useToast must be used within ToastProvider');
  return c;
}

const SILENT: ToastCtx = { notify: () => {} };

/**
 * Toast access for components that are useful on their own — a tool page
 * rendered in isolation (a test, a future embed) should still work, just
 * without the confirmations. Provider present → real toasts; absent → silence,
 * never a crash.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionalToast(): ToastCtx {
  return useContext(Ctx) ?? SILENT;
}
