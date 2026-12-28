'use client';

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true',
  );
}

/**
 * Traps Tab inside `ref`, closes on Escape, moves focus in on open and restores it on close
 * (reference `mountOverlay`). Only the top-most trap reacts, so nested dialogs (confirm inside modal) work.
 */
const stack: symbol[] = [];

export function useOverlayBehavior(
  root: HTMLElement | null,
  active: boolean,
  onEscape?: () => void,
  initialFocus?: RefObject<HTMLElement | null>,
) {
  // The trap is set up once per opening, while the closing callback may change with every keystroke in the dialog
  // (a form that asks before it drops unsaved words): Escape has to reach the newest one.
  const escape = useRef(onEscape);
  useEffect(() => {
    escape.current = onEscape;
  });
  useEffect(() => {
    if (!active || !root) return;
    const token = Symbol('overlay');
    stack.push(token);
    const previous = document.activeElement as HTMLElement | null;

    const target =
      initialFocus?.current ??
      root.querySelector<HTMLElement>('[data-autofocus]') ??
      focusableIn(root).find((el) => !el.hasAttribute('data-close')) ??
      focusableIn(root)[0] ??
      root;
    if (target === root && !root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
    target.focus();

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== token) return;
      if (e.key === 'Escape') {
        // An open listbox / calendar popover owns Escape (it closes itself first). A list that is part of the
        // dialog and always shown (`data-always-open`) has nothing to close, so Escape is the dialog's.
        const t = e.target instanceof Element ? e.target : null;
        if (t?.closest('.x-panel, [aria-expanded="true"]:not([data-always-open])')) return;
        e.stopPropagation();
        escape.current?.();
        return;
      }
      if (e.key !== 'Tab') return;
      // A popover (date picker, listbox) renders outside the dialog and traps Tab itself.
      if (e.target instanceof Element && e.target.closest('.x-panel')) return;
      const items = focusableIn(root);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const activeEl = document.activeElement;
      if (e.shiftKey && (activeEl === first || !root.contains(activeEl))) {
        last.focus();
        e.preventDefault();
      } else if (!e.shiftKey && (activeEl === last || !root.contains(activeEl))) {
        first.focus();
        e.preventDefault();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      const i = stack.indexOf(token);
      if (i >= 0) stack.splice(i, 1);
      if (previous && previous.isConnected) previous.focus();
    };
  }, [active, root]);
}
