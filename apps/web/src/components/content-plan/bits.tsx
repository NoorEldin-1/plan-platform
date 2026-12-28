'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { cx, Icon, Menu } from '@plan/ui';
import {
  PLAN_STATUSES,
  type ChannelState,
  type PlanChannel,
  type PlanStatus,
} from '@plan/validation';
import { useFormat } from '../../lib/use-format';
import { CHANNEL_INFO, partlyOut } from './plan-logic';

/** The platforms of a post. Colour is never the only sign: an icon and a hidden word carry the state. */
export function Platforms({
  channels,
}: {
  channels: readonly { channel: PlanChannel; state?: ChannelState }[];
}) {
  const t = useTranslations('contentPlan.channelState');
  if (channels.length === 0) return null;
  return (
    <span className="cp-pfs">
      {channels.map(({ channel, state = 'pending' }) => (
        <span
          key={channel}
          className={cx('cp-pf', `is-${state}`)}
          style={{ '--c': CHANNEL_INFO[channel].color } as CSSProperties}
          title={`${CHANNEL_INFO[channel].name}: ${t(state)}`}
        >
          {state === 'pending' ? (
            <i aria-hidden="true" />
          ) : (
            <Icon name={state === 'published' ? 'check' : 'x'} size={12} />
          )}
          <bdi>{CHANNEL_INFO[channel].name}</bdi>
          <span className="sr-only"> {t(state)}</span>
        </span>
      ))}
    </span>
  );
}

export function StatusPill({
  status,
  onChange,
  label,
}: {
  status: PlanStatus;
  /** Without it the status is only shown. */
  onChange?: (status: PlanStatus) => void;
  label: string;
}) {
  const t = useTranslations('contentPlan.status');
  if (!onChange) return <span className={`cp-st st-${status}`}>{t(status)}</span>;
  return (
    <Menu
      label={label}
      trigger={
        <button
          type="button"
          className={`cp-st st-${status}`}
          aria-label={`${label}: ${t(status)}`}
          data-testid="plan-status"
        >
          {t(status)}
          <Icon name="chevDown" size={12} />
        </button>
      }
      items={PLAN_STATUSES.map((s) => ({
        id: s,
        label: t(s),
        checked: s === status,
        onSelect: () => s !== status && onChange(s),
      }))}
    />
  );
}

/** What needs saying under the status: some platforms are out, or the time has passed. */
export function StatusNote({
  channels,
  late,
}: {
  channels: readonly { state: ChannelState }[];
  late: boolean;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const out = partlyOut(channels);
  if (out !== null)
    return (
      <span className="cp-sub">
        {t('partlyOut', { out: f.num(out), total: f.num(channels.length) })}
      </span>
    );
  return late ? <span className="cp-sub is-late">{t('late')}</span> : null;
}

/** One to five stars; choosing the current value again clears it. Arrow keys move, as in any radio group. */
export function Stars({
  value,
  onChange,
  label,
}: {
  value: number | null;
  onChange?: (value: number | null) => void;
  label: string;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const ref = useRef<HTMLSpanElement>(null);
  if (!onChange) {
    return value ? (
      <span className="cp-stars" role="img" aria-label={t('ratingOf', { value: f.num(value) })}>
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={cx('cp-star', n <= value && 'on')}>
            <Icon name="star" size={15} />
          </span>
        ))}
      </span>
    ) : (
      <span className="muted">{t('none')}</span>
    );
  }
  const move = (e: KeyboardEvent, n: number) => {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const by =
      e.key === 'ArrowUp' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
        ? 1
        : e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
          ? -1
          : 0;
    if (!by) return;
    e.preventDefault();
    const next = Math.min(5, Math.max(1, n + by));
    onChange(next);
    ref.current?.querySelectorAll('button')[next - 1]?.focus();
  };
  return (
    <span className="cp-stars" role="radiogroup" aria-label={label} ref={ref}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={t('ratingOf', { value: f.num(n) })}
          title={f.num(n)}
          tabIndex={value === n || (value === null && n === 1) ? 0 : -1}
          className={cx('cp-star', value !== null && n <= value && 'on')}
          onClick={() => onChange(value === n ? null : n)}
          onKeyDown={(e) => move(e, n)}
        >
          <Icon name="star" size={15} />
        </button>
      ))}
    </span>
  );
}

/**
 * Text edited where it is read. Enter or leaving saves, Escape cancels. When saving fails the typed text stays in
 * the field, so nothing has to be written twice.
 */
export function InlineText({
  value,
  placeholder,
  label,
  maxLength,
  multiline = false,
  onSave,
}: {
  value: string;
  placeholder: string;
  label: string;
  maxLength: number;
  multiline?: boolean;
  onSave: (value: string) => Promise<boolean>;
}) {
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const done = useRef(false);
  const close = (focus: boolean) => {
    setText(null);
    if (focus) requestAnimationFrame(() => button.current?.focus());
  };
  const save = async (focus: boolean) => {
    if (text === null || done.current) return;
    if (text.trim() === value.trim()) return close(focus);
    done.current = true;
    setSaving(true);
    const ok = await onSave(text.trim());
    setSaving(false);
    done.current = false;
    if (ok) close(focus);
  };
  if (text === null) {
    return (
      <button
        ref={button}
        type="button"
        className={cx('cp-inline', !value && 'is-empty')}
        aria-label={`${label}: ${value || placeholder}`}
        onClick={() => setText(value)}
      >
        <span className="cp-clamp" dir="auto">
          {value || placeholder}
        </span>
      </button>
    );
  }
  return (
    <textarea
      className="textarea cp-inline-edit"
      dir="auto"
      autoFocus
      rows={multiline ? 3 : 2}
      aria-label={label}
      maxLength={maxLength}
      value={text}
      readOnly={saving}
      aria-busy={saving || undefined}
      onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
      onChange={(e) =>
        setText(multiline ? e.target.value : e.target.value.replace(/\s*\n\s*/g, ' '))
      }
      onBlur={() => void save(false)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
          e.preventDefault();
          void save(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          done.current = false;
          close(true);
        }
      }}
    />
  );
}
