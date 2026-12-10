'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon, type IconName } from '../lib/icon';
import { Portal } from '../lib/portal';
import { cx } from '../lib/cx';
import { usePresence } from '../lib/motion';

export interface ToastOptions {
  tone?: 'green' | 'amber' | 'red' | 'blue';
  icon?: IconName;
  /** ms before auto dismiss; 0 keeps it until replaced. Default 4200 as in the reference. */
  duration?: number;
  action?: ReactNode;
}

interface ToastItem extends ToastOptions {
  id: number;
  message: ReactNode;
}

type ToastFn = (message: ReactNode, options?: ToastOptions) => number;
const ToastContext = createContext<ToastFn | null>(null);

export function useToast(): ToastFn {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}

function ToastView({ item, onDone }: { item: ToastItem; onDone: (id: number) => void }) {
  const [open, setOpen] = useState(true);
  const { mounted, leaving, onAnimationEnd } = usePresence(open);
  useEffect(() => {
    if (item.duration === 0) return;
    const t = setTimeout(() => setOpen(false), item.duration ?? 4200);
    return () => clearTimeout(t);
  }, [item.duration]);
  useEffect(() => {
    if (!mounted) onDone(item.id);
  }, [mounted, item.id, onDone]);
  if (!mounted) return null;
  return (
    <div className={cx('toast', leaving && 'is-leaving')} onAnimationEnd={onAnimationEnd}>
      <Icon
        name={item.icon ?? 'check'}
        size={16}
        style={item.tone ? { color: `var(--${item.tone})` } : undefined}
      />
      <div style={{ flex: 1 }}>{item.message}</div>
      {item.action}
    </div>
  );
}

/** Mount once near the root. The live region exists from first render so screen readers announce new toasts. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const toast = useCallback<ToastFn>((message, options) => {
    const id = ++seq.current;
    setItems((cur) => [...cur, { id, message, ...options }]);
    return id;
  }, []);
  const remove = useCallback((id: number) => setItems((cur) => cur.filter((t) => t.id !== id)), []);
  const value = useMemo(() => toast, [toast]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <Portal>
        <div className="toasts" role="status" aria-live="polite">
          {items.map((t) => (
            <ToastView key={t.id} item={t} onDone={remove} />
          ))}
        </div>
      </Portal>
    </ToastContext.Provider>
  );
}
