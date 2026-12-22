'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Button, Card, Field, Textarea, useToast } from '@plan/ui';
import {
  archiveWorkflowAction,
  describeWorkflowAction,
  publishWorkflowAction,
  setWorkflowEnabledAction,
} from '../../app/(shell)/automation/actions';
import type { DescribedWorkflow } from '../../lib/api/automation';
import { useAutomationError } from './common';

const EXAMPLES = ['done', 'monday', 'blocked'] as const;

/**
 * Write what should happen and the automation is built from it. The result is a draft shown in plain sentences: it
 * runs only after the person turns it on.
 */
export function DescribeWorkflow() {
  const t = useTranslations('automation.describe');
  const router = useRouter();
  const toast = useToast();
  const message = useAutomationError();
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'build' | 'on' | 'discard' | null>(null);
  const [built, setBuilt] = useState<DescribedWorkflow | null>(null);

  const build = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (text.trim().length < 10) {
      setError(t('tooShort'));
      return;
    }
    setBusy('build');
    setError(null);
    const res = await describeWorkflowAction({
      description: text.trim(),
      locale,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
    setBusy(null);
    if (res.ok) setBuilt(res.data);
    else setError(message(res.error));
  };

  const turnOn = async () => {
    if (!built) return;
    setBusy('on');
    const published = await publishWorkflowAction(built.workflow.id, built.workflow.version);
    const on = published.ok
      ? await setWorkflowEnabledAction(published.data.id, published.data.version, true)
      : published;
    if (on.ok) {
      toast(t('turnedOn', { name: on.data.name }), { tone: 'green', icon: 'check' });
      router.push('/automation');
      return;
    }
    setBusy(null);
    // Published but not enabled: keep the new version so a second try does not fail as stale.
    if (published.ok) setBuilt({ ...built, workflow: published.data });
    setError(message(on.error));
  };

  const discard = async () => {
    if (!built) return;
    setBusy('discard');
    const res = await archiveWorkflowAction(built.workflow.id, built.workflow.version);
    setBusy(null);
    if (res.ok) {
      setBuilt(null);
      setError(null);
    } else setError(message(res.error));
  };

  if (built) {
    return (
      <Card className="au-described" data-testid="described-workflow">
        <h2>{built.workflow.name}</h2>
        <p className="muted">{t('reviewSub')}</p>
        {built.steps.length ? (
          <ol className="au-described-steps">
            {built.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        ) : null}
        {built.questions.length ? (
          <section>
            <h3>{t('questions')}</h3>
            <ul>
              {built.questions.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ul>
          </section>
        ) : null}
        {built.valid ? null : (
          <p className="au-described-warn" role="status">
            {t('incomplete')}
          </p>
        )}
        {error ? (
          <p className="au-described-warn" role="alert">
            {error}
          </p>
        ) : null}
        <div className="row wrap gap-sm">
          {built.valid ? (
            <Button
              variant="dark"
              loading={busy === 'on'}
              disabled={busy !== null}
              onClick={() => void turnOn()}
              data-testid="described-on"
            >
              {t('turnOn')}
            </Button>
          ) : null}
          <Link
            className={built.valid ? 'btn' : 'btn btn-dark'}
            href={`/automation/${built.workflow.id}`}
            data-testid="described-edit"
          >
            {t('edit')}
          </Link>
          <Button
            variant="ghost"
            loading={busy === 'discard'}
            disabled={busy !== null}
            onClick={() => void discard()}
            data-testid="described-discard"
          >
            {t('discard')}
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <form className="stack" onSubmit={build} noValidate>
        <Field label={t('label')} error={error ?? undefined} hint={t('hint')} required>
          <Textarea
            value={text}
            rows={4}
            maxLength={2000}
            autoFocus
            onChange={(e) => setText(e.target.value)}
            data-testid="describe-text"
          />
        </Field>
        <div className="au-examples" role="group" aria-label={t('examples')}>
          {EXAMPLES.map((k) => (
            <button key={k} type="button" onClick={() => setText(t(`example.${k}`))}>
              {t(`example.${k}`)}
            </button>
          ))}
        </div>
        <div className="row">
          <Button
            type="submit"
            variant="dark"
            loading={busy === 'build'}
            data-testid="describe-build"
          >
            {t('build')}
          </Button>
          {busy === 'build' ? (
            <span className="muted" role="status">
              {t('building')}
            </span>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
