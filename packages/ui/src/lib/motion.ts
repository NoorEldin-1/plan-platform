'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** True when the user asked for reduced motion. Environments without matchMedia (jsdom) count as reduced. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Duration of the longest exit animation in the reference motion system (ms), used as a safety net. */
export const EXIT_MS = 260;

/**
 * Keeps an element mounted while its `.is-leaving` exit animation plays (reference `Plane.animateOut`).
 * `mounted` is what you render; `leaving` toggles the `is-leaving` class.
 */
export function usePresence(open: boolean) {
  const [mounted, setMounted] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    clearTimeout(timer.current);
    if (open) {
      setMounted(true);
      setLeaving(false);
      return;
    }
    if (!mounted) return;
    if (prefersReducedMotion()) {
      setMounted(false);
      return;
    }
    setLeaving(true);
    timer.current = setTimeout(() => {
      setMounted(false);
      setLeaving(false);
    }, EXIT_MS);
    return () => clearTimeout(timer.current);
  }, [open]);

  const onAnimationEnd = useCallback(() => {
    if (leaving) {
      clearTimeout(timer.current);
      setMounted(false);
      setLeaving(false);
    }
  }, [leaving]);

  return { mounted: open || mounted, leaving: !open && leaving, onAnimationEnd };
}
