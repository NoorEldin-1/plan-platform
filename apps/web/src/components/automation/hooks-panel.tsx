'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  useConfirm,
  useToast,
} from '@plan/ui';
import {
  createHookAction,
  disableHookAction,
  rotateHookAction,
} from '../../app/(shell)/automation/actions';
import type { Hook } from '../../lib/api/automation';
import { useAutomationError } from './common';

/**
 * Incoming webhook hooks (task 4.2 on the 4.1 API). A hook's secret is returned exactly once, when it is created or
 * rotated; it is shown in a dialog and never again. Rotating invalidates the old secret, so it asks first.
 */
export function HooksPanel({ hooks, canManage }: { hooks: Hook[]; canManage: boolean }) {
  const t = useTranslations('automation.hooks');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useAutomationError();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ hook: Hook; secret: string } | null>(null);
  const [warn, setWarn] = useState(false);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);

  function showSecret(value: { hook: Hook; secret: string }) {
    setWarn(false);
    setCopied(null);
    setSecret(value);
  }
  function closeSecret() {
    setSecret(null);
    setWarn(false);
    setCopied(null);
  }
  async function copy() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret.secret);
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError(t('nameRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    const r = await createHookAction(name.trim());
    setBusy(false);
    if (!r.ok) {
      setError(message(r.error));
      return;
    }
    setName('');
    showSecret(r.data);
    router.refresh();
  }

  async function rotate(hook: Hook) {
    const ok = await confirm({
      title: t('rotateTitle', { name: hook.name }),
      text: t('rotateText'),
      confirmLabel: t('rotate'),
      danger: true,
    });
    if (!ok) return;
    const r = await rotateHookAction(hook.id);
    if (!r.ok) {
      toast(message(r.error), { tone: 'red', icon: 'alert' });
      return;
    }
    showSecret(r.data);
    router.refresh();
  }

  async function disable(hook: Hook) {
    const ok = await confirm({
      title: t('disableTitle', { name: hook.name }),
      text: t('disableText'),
      confirmLabel: t('disable'),
      danger: true,
    });
    if (!ok) return;
    const r = await disableHookAction(hook.id);
    if (!r.ok) {
      toast(message(r.error), { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('disabled'), { tone: 'green', icon: 'check' });
    router.refresh();
  }

  return (
    <Card title={t('title')} sub={t('sub')} data-testid="hooks-panel">
      {hooks.length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <ul className="list au-hooks">
          {hooks.map((h) => (
            <li key={h.id} className="list-item au-hook" data-testid="hook-row">
              <div className="au-hook-main">
                <strong>{h.name}</strong>
                <code className="mono au-path">{h.path}</code>
              </div>
              <Badge tone={h.enabled ? 'green' : 'gray'}>
                {h.enabled ? t('enabled') : t('disabledState')}
              </Badge>
              {canManage && h.enabled ? (
                <div className="row">
                  <Button size="sm" onClick={() => void rotate(h)}>
                    {t('rotate')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void disable(h)}>
                    {t('disable')}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canManage ? (
        <form className="au-hook-form" onSubmit={create} noValidate>
          <Field label={t('name')} error={error ?? undefined} required>
            <Input
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              data-testid="hook-name"
            />
          </Field>
          <Button type="submit" disabled={busy}>
            {t('create')}
          </Button>
        </form>
      ) : null}
      <Modal
        open={secret !== null}
        // The secret is shown once: Esc, a click outside and the close button only remind the user to copy it.
        dismissible={false}
        onClose={() => setWarn(true)}
        closeLabel={t('secretClose')}
        title={t('secretTitle')}
        footer={
          <Button variant="dark" onClick={closeSecret} data-testid="secret-done">
            {t('secretDone')}
          </Button>
        }
      >
        {secret ? (
          <div className="stack">
            <p className="muted">{t('secretText')}</p>
            <Field label={t('secretLabel')}>
              <Input
                readOnly
                value={secret.secret}
                data-testid="hook-secret"
                className="mono"
                dir="ltr"
              />
            </Field>
            <div className="row">
              <Button size="sm" onClick={() => void copy()} data-testid="copy-secret">
                {t('copy')}
              </Button>
              <span role="status" aria-live="polite" className="muted" data-testid="copy-status">
                {copied === 'ok' ? t('copied') : copied === 'failed' ? t('copyFailed') : ''}
              </span>
            </div>
            <Field label={t('endpoint')}>
              <Input readOnly value={secret.hook.path} className="mono" dir="ltr" />
            </Field>
            {warn ? (
              <p className="error-text" role="alert" data-testid="secret-warning">
                {t('secretWarning')}
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </Card>
  );
}
