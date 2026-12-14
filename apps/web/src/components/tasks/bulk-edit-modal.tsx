'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Field, Input } from '@plan/ui';
import type { BulkTaskBody } from '../../lib/api/tasks';
import { DatePicker, Select } from '../controls';
import { FormModal } from '../organization/form-modal';
import type { BulkMember } from './bulk-bar';

type Mode = '' | 'add' | 'remove' | 'set' | 'clear';

const labels = (raw: string): string[] =>
  raw
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** The less common bulk changes: assignees, dates and labels. Whatever is left empty stays as it is. */
export function BulkEditModal({
  count,
  members,
  onClose,
  onApply,
}: {
  count: number;
  members: BulkMember[];
  onClose: () => void;
  onApply: (changes: BulkTaskBody['changes']) => Promise<string | null>;
}) {
  const t = useTranslations('taskBulk.edit');
  const [mode, setMode] = useState<Mode>('');
  const [person, setPerson] = useState('');
  const [start, setStart] = useState('');
  const [due, setDue] = useState('');
  const [add, setAdd] = useState('');
  const [remove, setRemove] = useState('');

  const assigneesOk = mode === '' || mode === 'clear' || person !== '';
  const changes: BulkTaskBody['changes'] = {
    ...(mode === 'clear'
      ? { assignees: { mode: 'set' as const, membershipIds: [] } }
      : mode !== '' && person
        ? { assignees: { mode, membershipIds: [person] } }
        : {}),
    ...(start ? { startDate: start } : {}),
    ...(due ? { dueDate: due } : {}),
    ...(labels(add).length ? { addTags: labels(add) } : {}),
    ...(labels(remove).length ? { removeTags: labels(remove) } : {}),
  };
  const any = Object.keys(changes).length > 0;
  const datesOk = !start || !due || due >= start;

  return (
    <FormModal
      title={t('title', { count })}
      submitLabel={t('submit')}
      valid={any && assigneesOk && datesOk}
      onClose={onClose}
      onSubmit={() => onApply(changes)}
      width="520px"
    >
      <p className="muted" style={{ margin: 0 }}>
        {t('hint')}
      </p>
      <div className="form-grid">
        <Field label={t('assignees')}>
          <Select
            value={mode}
            onChange={(v) => setMode(v as Mode)}
            emptyOption={t('keep')}
            options={[
              { value: 'add', label: t('modes.add') },
              { value: 'remove', label: t('modes.remove') },
              { value: 'set', label: t('modes.set') },
              { value: 'clear', label: t('modes.clear') },
            ]}
          />
        </Field>
        {mode !== '' && mode !== 'clear' ? (
          <Field label={t('member')} required>
            <Select
              value={person}
              onChange={setPerson}
              placeholder={t('pickMember')}
              options={members.map((m) => ({ value: m.membershipId, label: m.displayName }))}
            />
          </Field>
        ) : null}
      </div>
      <div className="form-grid">
        <Field label={t('startDate')}>
          <DatePicker value={start} onChange={setStart} clearable />
        </Field>
        <Field label={t('dueDate')} error={datesOk ? undefined : t('datesOrder')}>
          <DatePicker value={due} onChange={setDue} clearable min={start || undefined} />
        </Field>
      </div>
      <Field label={t('addLabels')} hint={t('labelsHint')}>
        <Input value={add} onChange={(e) => setAdd(e.target.value)} />
      </Field>
      <Field label={t('removeLabels')} hint={t('labelsHint')}>
        <Input value={remove} onChange={(e) => setRemove(e.target.value)} />
      </Field>
    </FormModal>
  );
}
