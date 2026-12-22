'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Button, Card, Field, Input, Textarea } from '@plan/ui';
import { createWorkflowAction } from '../../app/(shell)/automation/actions';
import { useAutomationError } from './common';

/** Step one of a new workflow: a name (and a description). The builder opens on the empty draft. */
export function NewWorkflowForm({ autoFocus = false }: { autoFocus?: boolean }) {
  const t = useTranslations('automation.new');
  const router = useRouter();
  const message = useAutomationError();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError(t('nameRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    const r = await createWorkflowAction({
      name: name.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
    });
    if (!r.ok) {
      setBusy(false);
      setError(message(r.error));
      return;
    }
    router.push(`/automation/${r.data.id}`);
  }

  return (
    <Card>
      <form className="stack au-new" onSubmit={submit} noValidate>
        <Field label={t('name')} error={error ?? undefined} required>
          <Input
            value={name}
            maxLength={120}
            autoFocus={autoFocus}
            onChange={(e) => setName(e.target.value)}
            data-testid="workflow-name"
          />
        </Field>
        <Field label={t('description')}>
          <Textarea
            value={description}
            maxLength={2000}
            rows={3}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <div className="row">
          <Button type="submit" variant="dark" disabled={busy} data-testid="create-workflow">
            {t('create')}
          </Button>
          <Link className="btn btn-ghost" href="/automation">
            {t('cancel')}
          </Link>
        </div>
      </form>
    </Card>
  );
}
