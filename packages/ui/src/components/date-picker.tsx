'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { cx } from '../lib/cx';
import {
  addDays,
  addMonths,
  formatDate,
  formatTime,
  isoOf,
  parseISO,
  parseTime,
  todayISO,
  toDate,
  validISO,
} from '../lib/date';
import { focusableIn } from '../lib/focus';
import { useFloatingPosition, useOutsidePress } from '../lib/floating';
import { Icon } from '../lib/icon';
import { Portal } from '../lib/portal';
import { useControllable } from '../lib/use-controllable';
import { useFieldControl } from './field';
import { FormValue } from './form-value';
import { Select } from './select';

export interface PickerLabels {
  pickDate: string;
  chooseDate: string;
  today: string;
  clear: string;
  previousMonth: string;
  nextMonth: string;
  month: string;
  year: string;
  pickTime: string;
  time: string;
  badTime: string;
}

export const DEFAULT_PICKER_LABELS: PickerLabels = {
  pickDate: 'Pick a date',
  chooseDate: 'Choose date',
  today: 'Today',
  clear: 'Clear',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  month: 'Month',
  year: 'Year',
  pickTime: 'Pick a time',
  time: 'Time',
  badTime: 'Enter a time like 09:30',
};

function docLocale(): string {
  if (typeof document === 'undefined') return 'en';
  return document.documentElement.lang || 'en';
}
function docRtl(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
}
function defaultWeekStart(locale: string): number {
  return locale.toLowerCase().startsWith('ar') ? 6 : 0;
}

interface CalendarProps {
  value?: string;
  min?: string;
  max?: string;
  onPick: (iso: string) => void;
  locale: string;
  weekStart: number;
  labels: PickerLabels;
  autoFocus?: boolean;
}

/** Month grid with roving tabindex and the full keyboard model (arrows, Home/End, PageUp/PageDown, Shift = year). */
export function Calendar({
  value,
  min,
  max,
  onPick,
  locale,
  weekStart,
  labels,
  autoFocus,
}: CalendarProps) {
  // Disabled (out of range) days are never a focus target: every move is clamped into [min, max].
  const clamp = (d: string) => (min && d < min ? min : max && d > max ? max : d);
  const initial = clamp(validISO(value) ? value : todayISO());
  const [view, setView] = useState(initial);
  const [focus, setFocus] = useState(initial);
  const gridRef = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(Boolean(autoFocus));
  const gid = `cg${useId().replace(/:/g, '')}`;
  const today = todayISO();
  const rtl = docRtl();

  const vp = parseISO(view);
  const first = isoOf(vp.y, vp.m, 1);
  const offset = (toDate(first).getUTCDay() - weekStart + 7) % 7;
  const start = addDays(first, -offset);
  const inRange = (d: string) => (!min || d >= min) && (!max || d <= max);
  const nf = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false }), [locale]);

  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-d="${focus}"]`)?.focus();
  });

  const goto = (raw: string) => {
    const d = clamp(raw);
    moveFocus.current = true;
    setFocus(d);
    const p = parseISO(d);
    if (p.y !== vp.y || p.m !== vp.m) setView(d);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const day = (e.target as HTMLElement).closest<HTMLElement>('.x-day');
    if (!day) return;
    const d = day.dataset.d!;
    let t: string;
    switch (e.key) {
      case 'ArrowRight':
        t = addDays(d, rtl ? -1 : 1);
        break;
      case 'ArrowLeft':
        t = addDays(d, rtl ? 1 : -1);
        break;
      case 'ArrowDown':
        t = addDays(d, 7);
        break;
      case 'ArrowUp':
        t = addDays(d, -7);
        break;
      case 'Home':
        t = addDays(d, -((toDate(d).getUTCDay() - weekStart + 7) % 7));
        break;
      case 'End':
        t = addDays(d, 6 - ((toDate(d).getUTCDay() - weekStart + 7) % 7));
        break;
      case 'PageDown':
        t = addMonths(d, e.shiftKey ? 12 : 1);
        break;
      case 'PageUp':
        t = addMonths(d, e.shiftKey ? -12 : -1);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (inRange(d)) onPick(d);
        return;
      default:
        return;
    }
    e.preventDefault();
    goto(t);
  };

  const monthEnd = (y: number, m: number) => addDays(addMonths(isoOf(y, m, 1), 1), -1);
  const monthOptions = Array.from({ length: 12 }, (_, i) => ({
    value: String(i),
    label: formatDate(isoOf(2026, i, 1), locale, { month: 'long' }),
    disabled: Boolean((min && monthEnd(vp.y, i) < min) || (max && isoOf(vp.y, i, 1) > max)),
  }));
  const yearFrom = min ? parseISO(min).y : Math.min(vp.y, 2015);
  const yearTo = max ? parseISO(max).y : Math.max(vp.y, 2040);
  const yearOptions: { value: string; label: string }[] = [];
  for (let y = Math.min(yearFrom, vp.y); y <= Math.max(yearTo, vp.y); y++)
    yearOptions.push({ value: String(y), label: nf.format(y) });
  const showMonth = (d: string) => {
    const next = clamp(d);
    setView(next);
    setFocus(next);
  };
  // aria-disabled (not disabled) at the ends: focus must not fall off the button the user just pressed.
  const atStart = Boolean(min && isoOf(vp.y, vp.m, 1) <= min);
  const atEnd = Boolean(max && monthEnd(vp.y, vp.m) >= max);
  const step = (n: number) => {
    if ((n < 0 && atStart) || (n > 0 && atEnd)) return;
    showMonth(addMonths(isoOf(vp.y, vp.m, 1), n));
  };
  const setMonthYear = (y: number, m: number) => showMonth(isoOf(y, m, 1));

  return (
    <div className="x-cal">
      <div className="x-cal-head">
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          aria-label={labels.previousMonth}
          aria-disabled={atStart || undefined}
          onClick={() => step(-1)}
        >
          <Icon name="chevLeft" size={16} flip />
        </button>
        <Select
          className="x-mini"
          aria-label={labels.month}
          testId="x-cal-month"
          value={String(vp.m)}
          options={monthOptions}
          onChange={(v) => setMonthYear(vp.y, Number(v))}
        />
        <Select
          className="x-mini"
          aria-label={labels.year}
          testId="x-cal-year"
          value={String(vp.y)}
          options={yearOptions}
          onChange={(v) => setMonthYear(Number(v), vp.m)}
        />
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          aria-label={labels.nextMonth}
          aria-disabled={atEnd || undefined}
          onClick={() => step(1)}
        >
          <Icon name="chevRight" size={16} flip />
        </button>
      </div>
      <div
        ref={gridRef}
        role="grid"
        id={gid}
        className="x-cal-grid"
        aria-label={formatDate(first, locale, { month: 'long', year: 'numeric' })}
        onKeyDown={onKeyDown}
      >
        <div role="row" className="x-week x-dows">
          {Array.from({ length: 7 }, (_, i) => {
            const d = addDays('2026-12-06', (weekStart + i) % 7);
            return (
              <span
                key={i}
                role="columnheader"
                className="x-dow"
                aria-label={formatDate(d, locale, { weekday: 'long' })}
              >
                {formatDate(d, locale, { weekday: 'short' })}
              </span>
            );
          })}
        </div>
        {Array.from({ length: 6 }, (_, r) => (
          <div key={r} role="row" className="x-week">
            {Array.from({ length: 7 }, (_, c) => {
              const d = addDays(start, r * 7 + c);
              const p = parseISO(d);
              const sel = d === value;
              const ok = inRange(d);
              const rovingHere = d === focus && p.m === vp.m && p.y === vp.y;
              return (
                <button
                  key={d}
                  type="button"
                  role="gridcell"
                  data-d={d}
                  className={cx(
                    'x-day',
                    p.m !== vp.m && 'out',
                    d === today && 'today',
                    sel && 'sel',
                  )}
                  tabIndex={rovingHere ? 0 : -1}
                  disabled={!ok}
                  aria-selected={sel}
                  aria-label={formatDate(d, locale, { dateStyle: 'full' })}
                  onClick={() => ok && onPick(d)}
                >
                  {nf.format(p.d)}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export interface DatePickerProps {
  /** `YYYY-MM-DD`, or empty. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  id?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Block form submit while empty (needs `name`). Defaults to the surrounding Field's `required`. */
  required?: boolean;
  placeholder?: string;
  /** Show the Clear action (default true). Set false for required dates. */
  clearable?: boolean;
  locale?: string;
  /** 0 = Sunday ... 6 = Saturday. Defaults to Saturday for Arabic, Sunday otherwise. */
  weekStart?: number;
  labels?: Partial<PickerLabels>;
  className?: string;
  testId?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/** Single date picker (reference `.x-date`): trigger + popover calendar, keyboard operable, RTL aware. */
export function DatePicker({
  value,
  defaultValue = '',
  onChange,
  name,
  id,
  min,
  max,
  disabled,
  invalid,
  required,
  placeholder,
  clearable = true,
  locale: localeProp,
  weekStart: weekStartProp,
  labels: labelsProp,
  className,
  testId,
  ...aria
}: DatePickerProps) {
  const field = useFieldControl();
  const uid = useId().replace(/:/g, '');
  const triggerId = id ?? field?.id ?? `xd${uid}`;
  const valueId = `${triggerId}-value`;
  const labels = { ...DEFAULT_PICKER_LABELS, ...labelsProp };
  const locale = localeProp ?? docLocale();
  const weekStart = weekStartProp ?? defaultWeekStart(locale);
  const [current, setCurrent] = useControllable<string>(value, defaultValue, onChange);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isOff = disabled ?? field?.disabled ?? false;
  const isInvalid = invalid ?? field?.invalid ?? false;
  const pos = useFloatingPosition(anchorRef, panelRef, open);
  const shown = validISO(current) ? current : '';

  const close = useCallback(() => setOpen(false), []);
  // The month and year Selects open their own listbox panel (a sibling portal): a press there is not "outside".
  useOutsidePress([anchorRef, panelRef], open, close, (t) =>
    Boolean((t as Element).closest?.('.x-panel')),
  );

  const choose = (d: string) => {
    setCurrent(d);
    setOpen(false);
    triggerRef.current?.focus();
  };
  const inRange = (d: string) => (!min || d >= min) && (!max || d <= max);

  const onPanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'Tab') {
      // Focus trap: Tab and Shift+Tab cycle through every control in the panel (prev, month, year, next, the day
      // grid's single tab stop, Today, Clear) and never leave it; Escape or a pick closes it.
      const items = focusableIn(e.currentTarget).filter((el) => el.tabIndex >= 0);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey
        ? items[at <= 0 ? items.length - 1 : at - 1]
        : items[at < 0 || at === items.length - 1 ? 0 : at + 1];
      e.preventDefault();
      next?.focus();
    }
  };

  // The accessible name must contain the visible text (WCAG 2.5.3). A plain aria-label would replace it, so the
  // label text lives in a visually hidden element and is joined with the visible value.
  const ariaLabelId = `${triggerId}-aria`;
  const labelBase =
    aria['aria-labelledby'] ?? field?.labelId ?? (aria['aria-label'] ? ariaLabelId : undefined);
  const labelledBy = labelBase ? `${labelBase} ${valueId}` : undefined;

  return (
    <div
      ref={anchorRef}
      className={cx(
        'x-ctl',
        'x-date',
        isInvalid && 'is-invalid',
        isOff && 'is-disabled',
        className,
      )}
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className="x-trigger"
        data-testid={testId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={labelledBy}
        aria-describedby={field?.describedBy}
        disabled={isOff}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open && !isOff) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="x-lead" aria-hidden="true">
          <Icon name="calendar" size={16} />
        </span>
        <span id={valueId} className={cx('x-val', !shown && 'is-ph')}>
          {shown ? formatDate(shown, locale) : (placeholder ?? labels.pickDate)}
        </span>
      </button>
      {aria['aria-label'] ? (
        <span id={ariaLabelId} className="sr-only">
          {aria['aria-label']}
        </span>
      ) : null}
      <FormValue name={name} value={shown} required={required ?? field?.required} />
      {open ? (
        <Portal>
          <div
            ref={panelRef}
            className="x-panel"
            role="dialog"
            aria-label={labels.chooseDate}
            onKeyDown={onPanelKeyDown}
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
          >
            <Calendar
              value={shown}
              min={min}
              max={max}
              onPick={choose}
              locale={locale}
              weekStart={weekStart}
              labels={labels}
              autoFocus
            />
            <div className="x-panel-foot">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={!inRange(todayISO())}
                onClick={() => choose(todayISO())}
              >
                {labels.today}
              </button>
              {clearable ? (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => choose('')}>
                  {labels.clear}
                </button>
              ) : null}
            </div>
          </div>
        </Portal>
      ) : null}
    </div>
  );
}

export interface TimeFieldProps {
  /** `HH:mm` (24 h), or empty. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  id?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Block form submit while empty (needs `name`). Defaults to the surrounding Field's `required`. */
  required?: boolean;
  /** Minutes between the suggested slots (default 30). */
  step?: number;
  placeholder?: string;
  locale?: string;
  labels?: Partial<PickerLabels>;
  className?: string;
  testId?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/** Time entry (reference `.x-time`): type 9, 9:30, 930 or 9pm, or pick from the suggestion list. */
export function TimeField({
  value,
  defaultValue = '',
  onChange,
  name,
  id,
  disabled,
  invalid,
  required,
  step = 30,
  placeholder,
  locale: localeProp,
  labels: labelsProp,
  className,
  testId,
  ...aria
}: TimeFieldProps) {
  const field = useFieldControl();
  const uid = useId().replace(/:/g, '');
  const inputId = id ?? field?.id ?? `xt${uid}`;
  const listId = `${inputId}-list`;
  const labels = { ...DEFAULT_PICKER_LABELS, ...labelsProp };
  const locale = localeProp ?? docLocale();
  const [current, setCurrent] = useControllable<string>(value, defaultValue, onChange);
  const show = (v: string) => {
    const t = v ? parseTime(v) : null;
    return t ? formatTime(t, locale) : '';
  };
  const [text, setText] = useState(show(current));
  const [bad, setBad] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const anchorRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const navigated = useRef(false);
  const isOff = disabled ?? field?.disabled ?? false;
  const isInvalid = bad || (invalid ?? field?.invalid ?? false);
  const pos = useFloatingPosition(anchorRef, panelRef, open, { matchWidth: true });

  const slots = useMemo(() => {
    const out: string[] = [];
    const s = Math.max(5, step);
    for (let t = 0; t < 1440; t += s)
      out.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
    return out;
  }, [step]);

  // Repaint the text when the value changes from outside (not while typing).
  useEffect(() => {
    if (document.activeElement?.id === inputId) return;
    setText(show(current));
    setBad(false);
  }, [current, locale, inputId]);

  const close = useCallback(() => {
    setOpen(false);
    setActive(-1);
  }, []);
  useOutsidePress([anchorRef, panelRef], open, close);

  const setVal = (v: string) => {
    setBad(false);
    setText(show(v));
    if (v !== current) setCurrent(v);
  };
  const commitText = () => {
    const txt = text.trim();
    if (!txt) {
      setBad(false);
      if (current) setCurrent('');
      return;
    }
    const t = parseTime(txt);
    if (t) setVal(t);
    else setBad(true);
  };

  const openList = () => {
    if (isOff) return;
    const t = parseTime(text) ?? current;
    let idx = t ? slots.indexOf(t) : -1;
    if (idx < 0 && t) {
      const mins = Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      idx = Math.min(slots.length - 1, Math.round(mins / Math.max(5, step)));
    }
    navigated.current = false;
    setActive(
      idx >= 0 ? idx : Math.min(slots.length - 1, Math.round((9 * 60) / Math.max(5, step))),
    );
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open || active < 0) return;
    panelRef.current
      ?.querySelector<HTMLElement>(`#${CSS.escape(`${listId}-o${active}`)}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, listId]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isOff) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return openList();
      navigated.current = true;
      setActive((a) => {
        const next = a + (e.key === 'ArrowDown' ? 1 : -1);
        return Math.max(0, Math.min(slots.length - 1, next));
      });
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        close();
        setText(show(current));
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && navigated.current && active >= 0) {
        setVal(slots[active]!);
      } else {
        commitText();
      }
      close();
    } else if (e.key === 'Tab') {
      close();
    }
  };

  return (
    <div
      ref={anchorRef}
      className={cx(
        'x-ctl',
        'x-time',
        isInvalid && 'is-invalid',
        isOff && 'is-disabled',
        className,
      )}
    >
      <div className="x-input">
        <span className="x-lead" aria-hidden="true">
          <Icon name="clock" size={16} />
        </span>
        <input
          id={inputId}
          type="text"
          className="x-inp"
          role="combobox"
          autoComplete="off"
          inputMode="numeric"
          data-testid={testId}
          aria-autocomplete="none"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active >= 0 ? `${listId}-o${active}` : undefined}
          aria-label={aria['aria-label']}
          aria-labelledby={aria['aria-label'] ? undefined : aria['aria-labelledby']}
          aria-invalid={isInvalid || undefined}
          aria-describedby={field?.describedBy}
          disabled={isOff}
          placeholder={placeholder ?? formatTime('09:00', locale)}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onClick={() => {
            if (!open) openList();
          }}
          onChange={(e) => {
            navigated.current = false;
            setBad(false);
            setText(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            // Let a click on a suggestion land before committing the typed text.
            setTimeout(() => {
              if (document.activeElement?.id === inputId) return;
              close();
              commitText();
            }, 0);
          }}
        />
      </div>
      {bad ? (
        <div className="x-err error-text" role="alert">
          {labels.badTime}
        </div>
      ) : null}
      <FormValue name={name} value={current} required={required ?? field?.required} />
      {open ? (
        <Portal>
          <div
            ref={panelRef}
            className="x-panel x-panel-time"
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
              aria-label={labels.pickTime}
              onMouseDown={(e) => e.preventDefault()}
            >
              {slots.map((s, i) => (
                <div
                  key={s}
                  id={`${listId}-o${i}`}
                  role="option"
                  data-value={s}
                  aria-selected={s === current}
                  className={cx('x-opt', i === active && 'is-active')}
                  onClick={() => {
                    setVal(s);
                    close();
                  }}
                  onMouseMove={() => i !== active && setActive(i)}
                >
                  <span className="x-opt-main">
                    <span className="x-opt-l">{formatTime(s, locale)}</span>
                  </span>
                  <span className="x-opt-ck" aria-hidden="true">
                    <Icon name="check" size={15} />
                  </span>
                </div>
              ))}
            </div>
          </div>
        </Portal>
      ) : null}
    </div>
  );
}

export interface DateTimePickerProps {
  /** `YYYY-MM-DDTHH:mm` (the `datetime-local` format), or empty. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  id?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Block form submit while empty (needs `name`). Defaults to the surrounding Field's `required`. */
  required?: boolean;
  step?: number;
  clearable?: boolean;
  locale?: string;
  weekStart?: number;
  labels?: Partial<PickerLabels>;
  className?: string;
  testId?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/** Date + time in one control; the value is always either both parts or empty. */
export function DateTimePicker({
  value,
  defaultValue = '',
  onChange,
  name,
  id,
  min,
  max,
  disabled,
  invalid,
  required,
  step,
  clearable,
  locale,
  weekStart,
  labels: labelsProp,
  className,
  testId,
  ...aria
}: DateTimePickerProps) {
  const labels = { ...DEFAULT_PICKER_LABELS, ...labelsProp };
  const field = useFieldControl();
  const uid = useId().replace(/:/g, '');
  const baseId = id ?? field?.id ?? `xdt${uid}`;
  const [current, setCurrent] = useControllable<string>(value, defaultValue, onChange);
  const [d = '', t = ''] = current.split('T');
  const date = validISO(d) ? d : '';
  const time = parseTime(t) ?? '';
  const emit = (nd: string, nt: string) => {
    if (!nd && !nt) return setCurrent('');
    setCurrent(`${nd || todayISO()}T${nt || '09:00'}`);
  };
  return (
    <div
      className={cx('x-dt', className)}
      style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', gap: 8 }}
    >
      <DatePicker
        id={baseId}
        testId={testId}
        value={date}
        onChange={(nd) => (nd ? emit(nd, time) : setCurrent(''))}
        min={min?.slice(0, 10)}
        max={max?.slice(0, 10)}
        disabled={disabled}
        invalid={invalid}
        clearable={clearable}
        locale={locale}
        weekStart={weekStart}
        labels={labels}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
      />
      <TimeField
        id={`${baseId}-time`}
        value={time}
        onChange={(nt) => (nt ? emit(date, nt) : setCurrent(''))}
        disabled={disabled}
        invalid={invalid}
        step={step}
        locale={locale}
        labels={labels}
        testId={testId ? `${testId}-time` : undefined}
        aria-label={labels.time}
      />
      <FormValue
        name={name}
        value={date && time ? `${date}T${time}` : ''}
        required={required ?? field?.required}
      />
    </div>
  );
}
