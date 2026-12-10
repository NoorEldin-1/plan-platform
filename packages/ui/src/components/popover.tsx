'use client';

import {
  cloneElement,
  useCallback,
  useId,
  useRef,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { cx } from '../lib/cx';
import { focusableIn } from '../lib/focus';
import { useFloatingPosition, useOutsidePress } from '../lib/floating';
import { Portal } from '../lib/portal';
import { usePresence } from '../lib/motion';
import { useControllable } from '../lib/use-controllable';

export interface PopoverProps {
  /** Panel content. */
  children: ReactNode;
  /** The element that toggles the popover (receives ref-less aria + click props). */
  trigger: ReactElement<Record<string, unknown>>;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  label?: string;
  width?: number | string;
  className?: string;
}

/** Generic anchored dialog panel (reference `.popover`). Outside press and Escape close and return focus to the trigger. */
export function Popover({
  children,
  trigger,
  open,
  defaultOpen = false,
  onOpenChange,
  label,
  width,
  className,
}: PopoverProps) {
  const [isOpen, setOpen] = useControllable<boolean>(open, defaultOpen, onOpenChange);
  const id = `pop${useId().replace(/:/g, '')}`;
  const anchorRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const { mounted, leaving, onAnimationEnd } = usePresence(isOpen);
  const pos = useFloatingPosition(anchorRef, panelRef, mounted);

  // Stable callback ref: focus moves into the panel once, when it mounts.
  const attachPanel = useCallback((el: HTMLDivElement | null) => {
    (panelRef as { current: HTMLDivElement | null }).current = el;
    if (el) (focusableIn(el)[0] ?? el).focus();
  }, []);

  const close = useCallback(
    (restore = false) => {
      setOpen(false);
      if (restore) anchorRef.current?.focus();
    },
    [setOpen],
  );
  useOutsidePress([anchorRef, panelRef], isOpen, () => close());

  const tprops = trigger.props as { onClick?: (e: MouseEvent) => void };
  return (
    <>
      {cloneElement(trigger, {
        ref: (el: HTMLElement | null) => {
          anchorRef.current = el;
        },
        'aria-haspopup': 'dialog',
        'aria-expanded': isOpen,
        'aria-controls': isOpen ? id : undefined,
        onClick: (e: MouseEvent) => {
          tprops.onClick?.(e);
          if (!e.defaultPrevented) setOpen(!isOpen);
        },
      })}
      {mounted ? (
        <Portal>
          <div
            ref={attachPanel}
            id={id}
            role="dialog"
            aria-label={label}
            tabIndex={-1}
            className={cx('popover is-fixed', leaving && 'is-leaving', className)}
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width }}
            onAnimationEnd={onAnimationEnd}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                close(true);
              }
            }}
          >
            {children}
          </div>
        </Portal>
      ) : null}
    </>
  );
}
