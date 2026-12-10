'use client';

import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Portal } from '../lib/portal';

export type TooltipSide = 'top' | 'bottom' | 'start' | 'end';

export interface TooltipProps {
  content: ReactNode;
  side?: TooltipSide;
  /** Delay before showing on hover (ms). Keyboard focus shows immediately. */
  delay?: number;
  children: ReactElement<Record<string, unknown>>;
}

/** Hover/focus tooltip. The trigger gets aria-describedby; Escape dismisses. */
export function Tooltip({ content, side = 'top', delay = 0, children }: TooltipProps) {
  const id = `tt${useId().replace(/:/g, '')}`;
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback(
    (immediate: boolean) => {
      clearTimeout(timer.current);
      if (immediate || delay <= 0) setOpen(true);
      else timer.current = setTimeout(() => setOpen(true), delay);
    },
    [delay],
  );
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(false);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const a = anchor.current;
    const t = tip.current;
    if (!a || !t) return;
    const r = a.getBoundingClientRect();
    const rtl = document.documentElement.dir === 'rtl';
    const gap = 8;
    let top: number;
    let left: number;
    const physical =
      side === 'start'
        ? rtl
          ? 'right'
          : 'left'
        : side === 'end'
          ? rtl
            ? 'left'
            : 'right'
          : side;
    if (physical === 'top') {
      top = r.top - t.offsetHeight - gap;
      left = r.left + r.width / 2 - t.offsetWidth / 2;
    } else if (physical === 'bottom') {
      top = r.bottom + gap;
      left = r.left + r.width / 2 - t.offsetWidth / 2;
    } else if (physical === 'left') {
      top = r.top + r.height / 2 - t.offsetHeight / 2;
      left = r.left - t.offsetWidth - gap;
    } else {
      top = r.top + r.height / 2 - t.offsetHeight / 2;
      left = r.right + gap;
    }
    setPos({
      top: Math.max(4, top),
      left: Math.max(4, Math.min(left, window.innerWidth - t.offsetWidth - 4)),
    });
  }, [open, side]);

  const props = children.props as {
    onMouseEnter?: (e: MouseEvent) => void;
    onMouseLeave?: (e: MouseEvent) => void;
    onFocus?: (e: FocusEvent) => void;
    onBlur?: (e: FocusEvent) => void;
    'aria-describedby'?: string;
  };

  return (
    <>
      {cloneElement(children, {
        ref: (el: HTMLElement | null) => {
          anchor.current = el;
        },
        'aria-describedby': open
          ? [props['aria-describedby'], id].filter(Boolean).join(' ')
          : props['aria-describedby'],
        onMouseEnter: (e: MouseEvent) => {
          props.onMouseEnter?.(e);
          show(false);
        },
        onMouseLeave: (e: MouseEvent) => {
          props.onMouseLeave?.(e);
          hide();
        },
        onFocus: (e: FocusEvent) => {
          props.onFocus?.(e);
          show(true);
        },
        onBlur: (e: FocusEvent) => {
          props.onBlur?.(e);
          hide();
        },
      })}
      {open ? (
        <Portal>
          <div
            ref={tip}
            id={id}
            role="tooltip"
            className="tooltip"
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
          >
            {content}
          </div>
        </Portal>
      ) : null}
    </>
  );
}
