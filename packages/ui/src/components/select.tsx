'use client';

import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cx } from '../lib/cx';
import { useControllable } from '../lib/use-controllable';
import { useFloatingPosition, useOutsidePress } from '../lib/floating';
import { Icon } from '../lib/icon';
import { Portal } from '../lib/portal';
import { useFieldControl } from './field';
import { FormValue } from './form-value';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  name?: string;
  id?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Block form submit while empty (needs `name`). Defaults to the surrounding Field's `required`. */
  required?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  emptyLabel?: string;
  className?: string;
  /** Forwarded to the trigger as `data-testid`. */
  testId?: string;
}

/**
 * Custom listbox select (reference `.x-select`): arrows / Home / End / PageUp / PageDown move,
 * Enter or Space pick, Escape closes, Tab closes, printable characters type-ahead.
 */
export function Select({
  options,
  value,
  defaultValue = '',
  onChange,
  placeholder = 'Select…',
  name,
  id,
  disabled,
  invalid,
  required,
  emptyLabel = 'No results',
  className,
  testId,
  ...aria
}: SelectProps) {
  const field = useFieldControl();
  const uid = useId().replace(/:/g, '');
  const triggerId = id ?? field?.id ?? `xs${uid}`;
  const listId = `${triggerId}-list`;
  const valueId = `${triggerId}-value`;
  const [current, setCurrent] = useControllable<string>(value, defaultValue, onChange);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ buf: '', timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const isOff = disabled ?? field?.disabled ?? false;
  const isInvalid = invalid ?? field?.invalid ?? false;

  const selected = options.find((o) => o.value === current);
  const pos = useFloatingPosition(anchorRef, panelRef, open, { matchWidth: true });

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);
  useOutsidePress([anchorRef, panelRef], open, close);

  const openList = (at?: 'first' | 'last') => {
    if (isOff) return;
    const sel = options.findIndex((o) => o.value === current && !o.disabled);
    const first = options.findIndex((o) => !o.disabled);
    const last = options.findLastIndex((o) => !o.disabled);
    setActive(at === 'last' ? last : at === 'first' ? first : sel >= 0 ? sel : first);
    setOpen(true);
  };

  const pick = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return;
    setCurrent(o.value);
    close();
    triggerRef.current?.focus();
  };

  const move = (delta: number) => {
    if (!options.length) return;
    let i = active < 0 ? (delta > 0 ? -1 : options.length) : active;
    do i += delta;
    while (i >= 0 && i < options.length && options[i]!.disabled);
    if (i >= 0 && i < options.length) setActive(i);
  };

  const typeahead = (ch: string): number => {
    const t = typed.current;
    clearTimeout(t.timer);
    t.buf += ch.toLowerCase();
    t.timer = setTimeout(() => (t.buf = ''), 700);
    const start =
      t.buf.length === 1
        ? Math.max(
            active,
            options.findIndex((o) => o.value === current),
          ) + 1
        : Math.max(active, 0);
    for (let k = 0; k < options.length; k++) {
      const i = (start + k) % options.length;
      const o = options[i]!;
      if (!o.disabled && o.label.toLowerCase().startsWith(t.buf)) return i;
    }
    return -1;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (isOff) return;
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    // A space inside a word being typed ("Send a") belongs to the type-ahead, it is not "open" / "pick".
    const typing = e.key === ' ' && typed.current.buf !== '';
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || (e.key === ' ' && !typing)) {
        e.preventDefault();
        openList();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        openList();
      } else if (e.key === 'Home') {
        e.preventDefault();
        openList('first');
      } else if (e.key === 'End') {
        e.preventDefault();
        openList('last');
      } else if (printable) {
        const i = typeahead(e.key);
        if (i >= 0) setCurrent(options[i]!.value);
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        move(-1);
        break;
      case 'PageDown':
        e.preventDefault();
        move(6);
        break;
      case 'PageUp':
        e.preventDefault();
        move(-6);
        break;
      case 'Home':
        e.preventDefault();
        setActive(options.findIndex((o) => !o.disabled));
        break;
      case 'End':
        e.preventDefault();
        setActive(options.findLastIndex((o) => !o.disabled));
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (typing) {
          const i = typeahead(e.key);
          if (i >= 0) setActive(i);
        } else if (active >= 0) pick(active);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close();
        break;
      case 'Tab':
        close();
        break;
      default:
        if (printable) {
          const i = typeahead(e.key);
          if (i >= 0) setActive(i);
          e.preventDefault();
        }
    }
  };

  const labelledBy = useMemo(() => {
    const base = aria['aria-labelledby'] ?? field?.labelId;
    return aria['aria-label'] ? undefined : base ? `${base} ${valueId}` : undefined;
  }, [aria, field?.labelId, valueId]);

  return (
    <div
      ref={anchorRef}
      className={cx(
        'x-ctl',
        'x-select',
        isInvalid && 'is-invalid',
        isOff && 'is-disabled',
        className,
      )}
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        className="x-trigger"
        data-testid={testId}
        data-value={current}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-o${active}` : undefined}
        aria-label={aria['aria-label']}
        aria-labelledby={labelledBy}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedBy}
        aria-required={required ?? field?.required ?? undefined}
        disabled={isOff}
        onFocus={() => {
          // A new visit starts a new word: leftovers from an earlier visit must not prefix the next one.
          clearTimeout(typed.current.timer);
          typed.current.buf = '';
        }}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => e.key === ' ' && e.preventDefault()}
      >
        <span id={valueId} className={cx('x-val', !selected && 'is-ph')}>
          {selected ? selected.label : placeholder}
        </span>
        <span className="x-chev" aria-hidden="true">
          <Icon name="chevDown" size={16} />
        </span>
      </button>
      {name ? (
        <FormValue name={name} value={current} required={required ?? field?.required} />
      ) : null}
      {open ? (
        <Portal>
          <div
            ref={panelRef}
            className="x-panel"
            style={{
              top: pos?.top ?? -9999,
              left: pos?.left ?? -9999,
              minWidth: pos?.minWidth,
              maxHeight: pos?.maxHeight,
            }}
          >
            <div
              id={listId}
              role="listbox"
              className="x-list"
              aria-label={aria['aria-label']}
              aria-labelledby={
                aria['aria-label'] ? undefined : (aria['aria-labelledby'] ?? field?.labelId)
              }
              onMouseDown={(e) => e.preventDefault()}
            >
              {options.length ? (
                options.map((o, i) => (
                  <div
                    key={o.value}
                    id={`${listId}-o${i}`}
                    role="option"
                    data-value={o.value}
                    aria-selected={o.value === current}
                    aria-disabled={o.disabled || undefined}
                    className={cx('x-opt', i === active && 'is-active', o.disabled && 'is-dis')}
                    onClick={() => pick(i)}
                    onMouseMove={() => !o.disabled && i !== active && setActive(i)}
                  >
                    <span className="x-opt-main">
                      <span className="x-opt-l">{o.label}</span>
                    </span>
                    <span className="x-opt-ck" aria-hidden="true">
                      <Icon name="check" size={15} />
                    </span>
                  </div>
                ))
              ) : (
                <div className="x-empty" role="presentation">
                  {emptyLabel}
                </div>
              )}
            </div>
          </div>
        </Portal>
      ) : null}
    </div>
  );
}
