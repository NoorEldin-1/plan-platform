'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Checkbox, Field, Input, useToast } from '@plan/ui';
import { createDeliverableAction } from '../../app/(shell)/projects/[id]/files/actions';

/** "Add deliverable" on the Files tab: a name and whether delivery needs it. Versions are uploaded afterwards. */
export function AddDeliverable({ projectId }: { projectId: string }) {
  const t = useTranslations('files.addDeliverable');
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [required, setRequired] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <div className="mb">
        <Button size="sm" icon="plus" onClick={() => setOpen(true)} data-testid="deliverable-add">
          {t('add')}
        </Button>
      </div>
    );
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    const res = await createDeliverableAction(projectId, { name: name.trim(), required });
    setBusy(false);
    if (!res.ok) {
      toast(res.error.message, { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('added'), { tone: 'green', icon: 'check' });
    setName('');
    setOpen(false);
    router.refresh();
  };
  return (
    <form
      className="stack mb"
      style={{ maxWidth: '32rem' }}
      onSubmit={(e) => void submit(e)}
      data-testid="deliverable-form"
    >
      <Field label={t('name')}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={160}
          required
          data-testid="deliverable-name"
        />
      </Field>
      <Checkbox
        label={t('required')}
        checked={required}
        onChange={(e) => setRequired(e.target.checked)}
      />
      <div className="row gap-sm">
        <Button
          type="submit"
          variant="dark"
          disabled={busy || !name.trim()}
          data-testid="deliverable-save"
        >
          {t('save')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
