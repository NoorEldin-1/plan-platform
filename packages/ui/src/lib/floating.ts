'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';

export interface FloatingPosition {
  top: number;
  left: number;
  minWidth?: number;
  maxHeight?: number;
}

/** Positions a fixed panel under its anchor, flipping above when needed and mirroring in RTL. */
export function useFloatingPosition(
  anchor: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
  open: boolean,
  opts: { matchWidth?: boolean; gap?: number } = {},
): FloatingPosition | null {
  const [pos, setPos] = useState<FloatingPosition | null>(null);
  const { matchWidth = false, gap = 6 } = opts;

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const a = anchor.current;
      const p = panel.current;
      if (!a) return;
      const r = a.getBoundingClientRect();
      const pw = p?.offsetWidth ?? 0;
      const ph = p?.offsetHeight ?? 0;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rtl = document.documentElement.dir === 'rtl' || getComputedStyle(a).direction === 'rtl';
      let left = rtl ? r.right - pw : r.left;
      left = Math.max(8, Math.min(left, vw - pw - 8));
      let top = r.bottom + gap;
      let maxHeight: number | undefined;
      if (top + ph > vh - 8 && r.top - ph - gap > 8) top = r.top - ph - gap;
      else if (top + ph > vh - 8) maxHeight = Math.max(160, vh - top - 10);
      setPos({
        top: Math.max(8, top),
        left,
        minWidth: matchWidth ? r.width : undefined,
        maxHeight,
      });
    };
    place();
    // second pass once the panel has real dimensions
    const raf = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchor, panel, matchWidth, gap]);

  return pos;
}

/** Calls `onOutside` for pointer presses outside every given element. */
export function useOutsidePress(
  refs: RefObject<HTMLElement | null>[],
  active: boolean,
  onOutside: () => void,
  /** Presses on these targets count as inside (e.g. a nested control's own popover). */
  ignore?: (target: Node) => boolean,
) {
  useLayoutEffect(() => {
    if (!active) return;
    const handler = (e: PointerEvent) => {
      const t = e.target as Node;
      if (refs.some((r) => r.current?.contains(t)) || ignore?.(t)) return;
      onOutside();
    };
    document.addEventListener('pointerdown', handler, true);
    return () => document.removeEventListener('pointerdown', handler, true);
  }, [active, onOutside]);
}
