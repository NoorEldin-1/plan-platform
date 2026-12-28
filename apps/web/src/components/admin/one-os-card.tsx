'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Badge, Button, Card, Field, Input, useConfirm, useToast } from '@plan/ui';
import {
  connectOneOsAction,
  disconnectOneOsAction,
} from '../../app/(shell)/admin/integrations/actions';
import type { ActionResult } from '../../lib/api/org';
import type { OneOsStatus } from '../../lib/api/content-plan';
import { RelTime } from '../rel-time';

/** Connects One OS, which publishes the posts of the content plan. The key goes in and is never shown again. */
export function OneOsCard({ initial }: { initial: OneOsStatus }) {
  const t = useTranslations('adminIntegrations.oneOs');
  const confirm = useConfirm();
  const toast = useToast();
  const [status, setStatus] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const run = async (action: () => Promise<ActionResult<OneOsStatus>>, done: string) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    const res = await action().catch(() => null);
    running.current = false;
    setBusy(false);
    if (!res?.ok) {
      const code = res ? res.error.code : 'OFFLINE';
      return setError(t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic'));
    }
    setStatus(res.data);
    setKey('');
    setEditing(false);
    toast(done, { tone: 'green', icon: 'check' });
  };
  const disconnect = async () => {
    const ok = await confirm({
      title: t('offTitle'),
      text: t('offText'),
      confirmLabel: t('disconnect'),
      cancelLabel: t('cancel'),
      danger: true,
    });
    if (ok) await run(disconnectOneOsAction, t('disconnected'));
  };

  const form = !status.connected || editing;
  return (
    <Card
      title="One OS"
      sub={t('sub')}
      data-testid="one-os-card"
      actions={
        <Badge tone={status.problem ? 'amber' : status.connected ? 'green' : 'gray'}>
          {t(status.problem ? 'state.problem' : status.connected ? 'state.on' : 'state.off')}
        </Badge>
      }
    >
      <div className="col" style={{ gap: 12 }}>
        {status.connected ? (
          <p>
            {t.rich('workspace', {
              name: () => <strong dir="auto">{status.workspaceName}</strong>,
            })}{' '}
            <span className="muted">
              {t.rich('key', { hint: () => <bdi dir="ltr">…{status.keyHint}</bdi> })}
              {status.syncedAt ? (
                <>
                  {' · '}
                  {t.rich('synced', { when: () => <RelTime at={status.syncedAt!} /> })}
                </>
              ) : null}
            </span>
          </p>
        ) : null}
        {status.problem ? <p className="error-text">{t(`problem.${status.problem}`)}</p> : null}
        {form ? (
          <form
            className="col"
            style={{ gap: 12, maxWidth: 520 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (key.trim().length < 8) return setError(t('errors.VALIDATION_FAILED'));
              void run(() => connectOneOsAction(key.trim()), t('connected'));
            }}
          >
            <Field label={t('keyLabel')} hint={t('keyHint')} error={error ?? undefined}>
              <Input
                type="password"
                dir="ltr"
                autoComplete="off"
                maxLength={500}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </Field>
            <div className="row wrap">
              <Button type="submit" variant="dark" loading={busy} disabled={!key.trim()}>
                {t('connect')}
              </Button>
              {editing ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setKey('');
                    setError(null);
                  }}
                >
                  {t('cancel')}
                </Button>
              ) : null}
            </div>
          </form>
        ) : (
          <>
            {error ? (
              <p className="error-text" role="alert">
                {error}
              </p>
            ) : null}
            <div className="row wrap">
              <Button disabled={busy} onClick={() => setEditing(true)}>
                {t('change')}
              </Button>
              <Button variant="ghost" loading={busy} onClick={() => void disconnect()}>
                {t('disconnect')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
