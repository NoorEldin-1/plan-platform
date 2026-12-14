'use client';

import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { cx } from '../lib/cx';
import { useFloatingPosition, useOutsidePress } from '../lib/floating';
import { Icon } from '../lib/icon';
import { Portal } from '../lib/portal';
import { useControllable } from '../lib/use-controllable';
import { useFieldControl } from './field';
import { FormValue } from './form-value';

export interface ComboboxOption {
  value: string;
  /** Shown instead of the value when given. */
  label?: string;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  /** The text in the input (free text is allowed: suggestions never restrict it). */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  id?: string;
  disabled?: boolean;
  invalid?: boolean;
  required?: boolean;
  placeholder?: string;
  emptyLabel?: string;
  className?: string;
  /** Extra class on the text input (e.g. `mono`). */
  inputClassName?: string;
  dir?: 'ltr' | 'rtl';
  /** Forwarded to the input as `data-testid`. */
  testId?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/**
 * Editable combobox (reference `.x-combobox`): type anything, or filter and pick from the suggestions.
 * Arrows move, Enter picks the highlighted suggestion, Escape closes, Tab leaves.
 */
export function Combobox({
  options,
  value,
  defaultValue = '',
  onChange,
  name,
  id,
  disabled,
  invalid,
  required,
  placeholder,
  emptyLabel = 'No suggestions',
  className,
  inputClassName,
  dir,
  testId,
  ...aria
}: ComboboxProps) {
  const field = useFieldControl();
  const uid = useId().replace(/:/g, '');
  const inputId = id ?? field?.id ?? `xc${uid}`;
  const listId = `${inputId}-list`;
  const [current, setCurrent] = useControllable<string>(value, defaultValue, onChange);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [filtering, setFiltering] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isOff = disabled ?? field?.disabled ?? false;
  const isInvalid = invalid ?? field?.invalid ?? false;
  const pos = useFloatingPosition(anchorRef, panelRef, open, { matchWidth: true });

  // Opening shows everything; only typing narrows the list down.
  const shown = useMemo(() => {
    const q = current.trim().toLowerCase();
    if (!filtering || !q) return options;
    return options.filter((o) => (o.label ?? o.value).toLowerCase().includes(q));
  }, [options, current, filtering]);

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
    setFiltering(false);
  }, []);
  useOutsidePress([anchorRef, panelRef], open, close);

  useLayoutEffect(() => {
    if (!open || active < 0) return;
    panelRef.current
      ?.querySelector<HTMLElement>(`#${CSS.escape(`${listId}-o${active}`)}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, listId]);

  const pick = (i: number) => {
    const o = shown[i];
    if (!o) return;
    setCurrent(o.value);
    close();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isOff) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(shown.length ? 0 : -1);
        return;
      }
      if (!shown.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((a) =>
        a < 0 ? (step > 0 ? 0 : shown.length - 1) : (a + step + shown.length) % shown.length,
      );
    } else if (e.key === 'Enter') {
      if (open && active >= 0) {
        e.preventDefault();
        pick(active);
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    } else if (e.key === 'Tab') {
      close();
    }
  };

  return (
    <div
      ref={anchorRef}
      className={cx(
        'x-ctl',
        'x-combo',
        isInvalid && 'is-invalid',
        isOff && 'is-disabled',
        className,
      )}
    >
      <div className="x-input">
        <input
          id={inputId}
          type="text"
          className={cx('x-inp', inputClassName)}
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          dir={dir}
          data-testid={testId}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active >= 0 ? `${listId}-o${active}` : undefined}
          aria-label={aria['aria-label']}
          aria-labelledby={aria['aria-label'] ? undefined : aria['aria-labelledby']}
          aria-invalid={isInvalid || undefined}
          aria-describedby={field?.describedBy}
          aria-required={required ?? field?.required ?? undefined}
          disabled={isOff}
          placeholder={placeholder}
          value={current}
          onClick={() => {
            if (!open && !isOff) {
              setOpen(true);
              setActive(-1);
            }
          }}
          onChange={(e) => {
            setCurrent(e.target.value);
            setFiltering(true);
            setOpen(true);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            // Let a click on a suggestion land before closing.
            setTimeout(() => {
              if (document.activeElement?.id !== inputId) close();
            }, 0);
          }}
        />
        <span className="x-chev" aria-hidden="true">
          <Icon name="chevDown" size={16} />
        </span>
      </div>
      <FormValue name={name} value={current} required={required ?? field?.required} />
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
              onMouseDown={(e) => e.preventDefault()}
            >
              {shown.length ? (
                shown.map((o, i) => (
                  <div
                    key={o.value}
                    id={`${listId}-o${i}`}
                    role="option"
                    data-value={o.value}
                    aria-selected={o.value === current}
                    className={cx('x-opt', i === active && 'is-active')}
                    onClick={() => pick(i)}
                    onMouseMove={() => i !== active && setActive(i)}
                  >
                    <span className="x-opt-main">
                      <span className="x-opt-l">{o.label ?? o.value}</span>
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
