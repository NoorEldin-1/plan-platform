'use client';

import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { Badge, type BadgeTone } from '@plan/ui';
import { useFormat } from '../../lib/use-format';

const RUN_TONE: Record<string, BadgeTone> = {
  queued: 'gray',
  running: 'blue',
  succeeded: 'green',
  skipped: 'gray',
  failed: 'red',
  blocked: 'amber',
  cancelled: 'gray',
  denied: 'red',
};

/** Status of a run or of a step (same vocabulary). */
export function RunStatusBadge({ status }: { status: string }) {
  const t = useTranslations('automation.status');
  return (
    <Badge tone={RUN_TONE[status] ?? 'gray'} dot data-testid="run-status" data-status={status}>
      {t.has(status) ? t(status) : status}
    </Badge>
  );
}

/** Message for an API failure code (falls back to a generic message for codes we do not know). */
export function useAutomationError(): (error: { code: string; message?: string }) => string {
  const t = useTranslations('automation.errors');
  return (error) => (t.has(error.code) ? t(error.code) : t('generic'));
}

/** A timestamp with seconds (run timelines need them). `f.date` formats in UTC, as every date of the app. */
export function Stamp({ value }: { value: string | null }) {
  const f = useFormat();
  if (!value) return <span className="muted">—</span>;
  return (
    <time dateTime={value}>
      {f.date(value, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })}
    </time>
  );
}

/** A sanitized error recorded by the engine: its code, and its message when there is one. */
export function SanitizedErrorText({
  error,
}: {
  error: { code: string; message: string | null } | null;
}) {
  const t = useTranslations('automation.runErrors');
  if (!error) return null;
  // Known codes read in the user's language; the engine's own (sanitized, English) text is the fallback.
  const known = t.has(error.code);
  return (
    <span className="au-error" data-testid="sanitized-error" data-code={error.code}>
      <code>{error.code}</code>
      {known ? <span> {t(error.code)}</span> : error.message ? <span> {error.message}</span> : null}
    </span>
  );
}

/** Formats a trigger instant for step summaries, in the user's locale (UTC, labelled as such). */
export function useFormatAt(): (iso: string) => string {
  const f = useFormat();
  return useCallback(
    (iso: string) =>
      `${f.date(iso, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} UTC`,
    [f],
  );
}
