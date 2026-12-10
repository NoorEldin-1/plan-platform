'use client';

import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { cx } from '../lib/cx';
import { Icon, type IconName } from '../lib/icon';
import { useFloatingPosition, useOutsidePress } from '../lib/floating';
import { Portal } from '../lib/portal';
import { usePresence } from '../lib/motion';

export type MenuEntry =
  | {
      type?: 'item';
      id: string;
      label: ReactNode;
      icon?: IconName;
      onSelect?: () => void;
      href?: string;
      danger?: boolean;
      disabled?: boolean;
      /** Renders as menuitemradio with this checked state. */
      checked?: boolean;
      /** Leading custom node (e.g. avatar). */
      leading?: ReactNode;
    }
  | { type: 'separator'; id: string }
  | { type: 'label'; id: string; label: ReactNode };

export interface MenuProps {
  trigger: ReactElement<Record<string, unknown>>;
  items: MenuEntry[];
  label?: string;
  width?: number | string;
  className?: string;
}

/**
 * Action menu (reference `.popover` + `.menu-item`). Roving focus: arrows / Home / End / type-ahead,
 * Enter or Space activates, Escape and Tab close, Escape returns focus to the trigger.
 */
export function Menu({ trigger, items, label, width, className }: MenuProps) {
  const [open, setOpen] = useState(false);
  const id = `menu${useId().replace(/:/g, '')}`;
  const anchorRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const initial = useRef<'first' | 'last'>('first');
  const buf = useRef({ s: '', t: undefined as ReturnType<typeof setTimeout> | undefined });
  const { mounted, leaving, onAnimationEnd } = usePresence(open);
  const pos = useFloatingPosition(anchorRef, panelRef, mounted);

  const close = useCallback((restore: boolean) => {
    setOpen(false);
    if (restore) anchorRef.current?.focus();
  }, []);
  useOutsidePress([anchorRef, panelRef], open, () => close(false));

  const enabledNodes = () =>
    Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>(
        '[role^="menuitem"]:not([aria-disabled="true"])',
      ) ?? [],
    );

  useEffect(() => {
    if (!open || !pos) return;
    // focus once positioned
    const nodes = enabledNodes();
    const target = initial.current === 'last' ? nodes[nodes.length - 1] : nodes[0];
    if (!panelRef.current?.contains(document.activeElement)) target?.focus();
  }, [open, pos === null]);

  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const nodes = enabledNodes();
    const i = nodes.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      nodes[(n + nodes.length) % nodes.length]?.focus();
    };
    switch (e.key) {
      case 'ArrowDown':
        return go(i + 1);
      case 'ArrowUp':
        return go(i < 0 ? nodes.length - 1 : i - 1);
      case 'Home':
        return go(0);
      case 'End':
        return go(nodes.length - 1);
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        return close(true);
      case 'Tab':
        return close(false);
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
          const b = buf.current;
          clearTimeout(b.t);
          b.s += e.key.toLowerCase();
          b.t = setTimeout(() => (b.s = ''), 600);
          const start = b.s.length === 1 ? i + 1 : Math.max(i, 0);
          for (let k = 0; k < nodes.length; k++) {
            const n = nodes[(start + k) % nodes.length]!;
            if ((n.textContent ?? '').trim().toLowerCase().startsWith(b.s)) {
              n.focus();
              break;
            }
          }
        }
    }
  };

  const tprops = trigger.props as {
    onClick?: (e: MouseEvent) => void;
    onKeyDown?: (e: KeyboardEvent) => void;
  };

  return (
    <>
      {cloneElement(trigger, {
        ref: (el: HTMLElement | null) => {
          anchorRef.current = el;
        },
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-controls': open ? id : undefined,
        onClick: (e: MouseEvent) => {
          tprops.onClick?.(e);
          if (e.defaultPrevented) return;
          initial.current = 'first';
          setOpen((v) => !v);
        },
        onKeyDown: (e: KeyboardEvent) => {
          tprops.onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            initial.current = e.key === 'ArrowUp' ? 'last' : 'first';
            setOpen(true);
          }
        },
      })}
      {mounted ? (
        <Portal>
          <div
            ref={panelRef}
            id={id}
            role="menu"
            aria-label={label}
            className={cx('popover is-fixed', leaving && 'is-leaving', className)}
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width }}
            onKeyDown={onPanelKey}
            onAnimationEnd={onAnimationEnd}
          >
            {items.map((it) => {
              if (it.type === 'separator')
                return <div key={it.id} role="separator" className="menu-sep" />;
              if (it.type === 'label')
                return (
                  <div key={it.id} className="eyebrow menu-label" role="presentation">
                    {it.label}
                  </div>
                );
              const role = it.checked !== undefined ? 'menuitemradio' : 'menuitem';
              const common = {
                role,
                tabIndex: -1,
                'aria-disabled': it.disabled || undefined,
                'aria-checked': it.checked,
                className: cx('menu-item', it.danger && 'is-danger'),
                style: it.danger ? { color: 'var(--red)' } : undefined,
                onClick: (e: MouseEvent) => {
                  if (it.disabled) {
                    e.preventDefault();
                    return;
                  }
                  it.onSelect?.();
                  close(!it.href);
                },
              };
              const inner = (
                <>
                  {it.leading ?? (it.icon ? <Icon name={it.icon} size={16} /> : null)}
                  <span style={{ flex: 1 }}>{it.label}</span>
                  {it.checked ? <Icon name="check" size={15} /> : null}
                </>
              );
              return it.href ? (
                <a key={it.id} href={it.href} {...common}>
                  {inner}
                </a>
              ) : (
                <button key={it.id} type="button" {...common}>
                  {inner}
                </button>
              );
            })}
          </div>
        </Portal>
      ) : null}
    </>
  );
}
