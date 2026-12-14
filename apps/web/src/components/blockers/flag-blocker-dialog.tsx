'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, Field, Modal, Textarea, useToast } from '@plan/ui';
import { blockerPeopleAction, flagBlockerAction } from '../../app/(shell)/me/blocker-actions';
import { BLOCKER_IMPACTS, type BlockerImpact } from '../../lib/api/blockers';
import { Select } from '../controls';
import './blockers.css';

/** A task the person may flag: only tasks that are open and not already blocked reach this list. */
export interface BlockerTask {
  id: string;
  code: string;
  title: string;
  version: number;
  projectId: string;
}

/** Task states the state machine lets a person block (kept here so the list is short and the API still decides). */
export const BLOCKABLE_STATUSES = new Set(['todo', 'in_progress', 'changes_requested']);

const KNOWN_ERRORS = [
  'STALE_VERSION',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'INVALID_TRANSITION',
];

/**
 * "Flag a blocker" (reference `blockerModal`): pick the task, say what is blocking it, who can unblock it and the
 * impact. The project manager, the reviewer and the person named are told straight away.
 */
export function FlagBlockerDialog({
  tasks,
  taskId,
  open,
  onClose,
}: {
  tasks: BlockerTask[];
  /** Preselected task (the row the dialog was opened from). */
  taskId?: string | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('blockers');
  const toast = useToast();
  const router = useRouter();
  const [round, setRound] = useState(0);
  return (
    <Modal
      open={open}
      title={t('title')}
      onClose={() => {
        setRound((r) => r + 1);
        onClose();
      }}
      width="520px"
    >
      {tasks.length === 0 ? (
        <p className="hint" role="status" data-testid="blocker-none">
          {t('noTask')}
        </p>
      ) : (
        <BlockerForm
          key={round}
          tasks={tasks}
          taskId={taskId}
          onCancel={onClose}
          onDone={() => {
            toast(t('flagged'), { tone: 'green', icon: 'flag' });
            router.refresh();
            onClose();
          }}
        />
      )}
    </Modal>
  );
}

function BlockerForm({
  tasks,
  taskId,
  onCancel,
  onDone,
}: {
  tasks: BlockerTask[];
  taskId: string | undefined;
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('blockers');
  const toast = useToast();
  const router = useRouter();
  const [task, setTask] = useState(
    taskId && tasks.some((x) => x.id === taskId) ? taskId : (tasks[0]?.id ?? ''),
  );
  const [reason, setReason] = useState('');
  const [impact, setImpact] = useState<BlockerImpact>('medium');
  const [who, setWho] = useState('');
  const [people, setPeople] = useState<{ membershipId: string; displayName: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [showError, setShowError] = useState(false);
  const selected = tasks.find((x) => x.id === task);
  const projectId = selected?.projectId;

  useEffect(() => {
    let live = true;
    setWho('');
    setPeople([]);
    if (!projectId) return;
    void blockerPeopleAction(projectId).then((res) => {
      if (live && res.ok) setPeople(res.data);
    });
    return () => {
      live = false;
    };
  }, [projectId]);

  async function submit() {
    if (!selected) return;
    if (reason.trim() === '') {
      setShowError(true);
      return;
    }
    setBusy(true);
    const res = await flagBlockerAction(selected.id, {
      expectedVersion: selected.version,
      reason: reason.trim(),
      impact,
      ...(who ? { unblockerMembershipId: who } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      toast(
        KNOWN_ERRORS.includes(res.error.code) ? t(`errors.${res.error.code}`) : t('errors.generic'),
        {
          tone: 'amber',
          icon: 'alert',
        },
      );
      if (res.error.code === 'STALE_VERSION') router.refresh();
      return;
    }
    onDone();
  }

  return (
    <form
      className="bl-form"
      noValidate
      data-testid="flag-blocker-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label={t('fields.task')} required>
        <Select
          name="task"
          value={task}
          onChange={setTask}
          options={tasks.map((x) => ({ value: x.id, label: `${x.code} · ${x.title}` }))}
        />
      </Field>
      <Field
        label={t('fields.reason')}
        required
        error={showError && reason.trim() === '' ? t('reasonRequired') : undefined}
      >
        <Textarea
          name="reason"
          rows={3}
          maxLength={1000}
          value={reason}
          placeholder={t('reasonPlaceholder')}
          onChange={(e) => setReason(e.target.value)}
          data-testid="bl-reason"
        />
      </Field>
      <div className="bl-grid">
        <Field label={t('fields.who')}>
          <Select
            name="who"
            value={who}
            onChange={setWho}
            emptyOption={t('whoNobody')}
            options={people.map((p) => ({ value: p.membershipId, label: p.displayName }))}
          />
        </Field>
        <Field label={t('fields.impact')}>
          <Select
            name="impact"
            value={impact}
            onChange={(v) => setImpact(v as BlockerImpact)}
            options={BLOCKER_IMPACTS.map((i) => ({ value: i, label: t(`impact.${i}`) }))}
          />
        </Field>
      </div>
      <p className="hint">{t('hint')}</p>
      <div className="row wrap" style={{ gap: 8 }}>
        <Button onClick={onCancel}>{t('cancel')}</Button>
        <Button
          type="submit"
          variant="dark"
          icon="flag"
          loading={busy}
          disabled={busy}
          data-testid="bl-submit"
        >
          {t('submit')}
        </Button>
      </div>
    </form>
  );
}
