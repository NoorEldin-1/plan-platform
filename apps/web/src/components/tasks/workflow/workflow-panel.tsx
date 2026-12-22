'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, Icon, Textarea, useToast } from '@plan/ui';
import {
  listTaskFilesAction,
  submitTaskAction,
  transitionTaskAction,
} from '../../../app/(shell)/tasks/workflow-actions';
import type { FileItem } from '../../../lib/api/files';
import type { AvailableTransition, Workflow } from '../../../lib/api/task-workflow';
import { useFormat } from '../../../lib/use-format';
import { FileUpload } from '../../files/file-upload';
import { FormModal } from '../../organization/form-modal';
import { STATUS_TONE } from '../labels';
import { useTaskSync } from '../task-sync';
import './workflow.css';

/** Moves a person can make from the status menu (the submit move has its own dialog). */
function menuMoves(w: Workflow): AvailableTransition[] {
  return w.transitions.filter((m) => m.channel === 'user');
}

/** Status control, submit/review actions, frozen submissions and the status history of a task (spec p.5). */
export function WorkflowPanel({
  workflow,
  acceptance,
}: {
  workflow: Workflow;
  acceptance: { id: string; text: string; done: boolean }[];
}) {
  const t = useTranslations('taskWorkflow');
  const ts = useTranslations('tasks.status');
  const { refreshing, refresh } = useTaskSync();
  const toast = useToast();
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const [menu, setMenu] = useState(false);
  const [pending, setPending] = useState<AvailableTransition | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<FileItem[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  const submitMove = workflow.transitions.find((m) => m.channel === 'submit');
  const moves = menuMoves(workflow);
  const who = (p: { displayName: string } | null) => p?.displayName ?? t('someone');
  const errorText = (code: string) =>
    t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');
  const latestFeedback = workflow.history.find(
    (h) =>
      h.action === 'request_changes' || h.action === 'reject' || h.action === 'approval_changes',
  );
  const allDone = acceptance.every((a) => a.done);

  async function move(m: AvailableTransition, why: string): Promise<string | null> {
    const res = await transitionTaskAction(workflow.taskId, {
      to: m.to,
      expectedVersion: workflow.version,
      ...(why.trim() ? { reason: why.trim() } : {}),
    });
    if (!res.ok) return errorText(res.error.code);
    toast(t('moved', { status: ts(m.to) }), { tone: 'green', icon: 'check' });
    refresh();
    return null;
  }

  async function openSubmit() {
    setSubmitOpen(true);
    setFiles(null);
    setPicked([]);
    const res = await listTaskFilesAction(workflow.taskId);
    setFiles(res.ok ? res.data.filter((x) => x.status === 'clean') : []);
  }

  return (
    <div className="stack mb" data-testid="workflow-panel">
      <Card>
        <div className="card-head">
          <h3>{t('title')}</h3>
          <Badge tone={STATUS_TONE[workflow.status]} data-testid="wf-status">
            {ts(workflow.status)}
          </Badge>
        </div>
        <div className="wf-body">
          {workflow.blocked ? (
            <div className="banner mb" role="status" data-testid="wf-blocked">
              <Icon name="lock" size={16} />
              <div>
                <b>{t('blocked')}</b> {workflow.blocked.reason}
              </div>
            </div>
          ) : null}
          {workflow.review?.owner && workflow.status === 'in_review' ? (
            <div className="banner mb" role="status" data-testid="wf-review">
              <Icon name="eye" size={16} />
              <div>
                {t('reviewBy', { name: who(workflow.review.owner) })}
                {workflow.review.dueAt
                  ? ` · ${t('reviewDue', { date: f.date(workflow.review.dueAt) })}`
                  : ''}
              </div>
            </div>
          ) : null}
          {workflow.status === 'pending_approval' ? (
            <div className="banner mb" role="status" data-testid="wf-approval">
              <Icon name="clock" size={16} />
              <div>{t('pendingApproval')}</div>
            </div>
          ) : null}
          {workflow.warnings.openSubtasks > 0 &&
          workflow.transitions.some(
            (m) => m.action === 'complete' || m.action === 'pass_review',
          ) ? (
            <div className="banner mb" role="status" data-testid="wf-open-subtasks">
              <Icon name="alert" size={16} />
              <div>{t('openSubtasks', { count: workflow.warnings.openSubtasks })}</div>
            </div>
          ) : null}
          {workflow.approvalPolicyMissing ? (
            <div className="banner danger mb" role="alert">
              <Icon name="alert" size={16} />
              <div>{t('errors.TASK_APPROVAL_POLICY_MISSING')}</div>
            </div>
          ) : null}
          {latestFeedback && workflow.status === 'changes_requested' ? (
            <div className="wf-feedback" data-testid="wf-feedback">
              <b>{t('feedback', { name: who(latestFeedback.actor) })}</b>
              <p>{latestFeedback.reason}</p>
            </div>
          ) : null}

          <div className="row wf-actions">
            {submitMove ? (
              <Button
                variant="dark"
                data-testid="wf-submit"
                disabled={refreshing}
                onClick={openSubmit}
              >
                {t('submitForReview')}
              </Button>
            ) : null}
            {moves.length > 0 ? (
              <div className="wf-menu">
                <Button
                  data-testid="wf-move"
                  aria-expanded={menu}
                  disabled={refreshing}
                  onClick={() => setMenu(!menu)}
                >
                  {t('moveTo')}
                </Button>
                {menu ? (
                  <ul className="wf-menu-list" role="menu">
                    {moves.map((m) => (
                      <li key={`${m.action}-${m.to}`} role="none">
                        <button
                          type="button"
                          role="menuitem"
                          data-testid={`wf-move-${m.action}`}
                          disabled={refreshing}
                          onClick={() => {
                            setMenu(false);
                            setReason('');
                            if (m.reasonRequired) setPending(m);
                            else void move(m, '').then((e) => e && toast(e, { tone: 'red' }));
                          }}
                        >
                          {t(`action.${m.action}`)}
                          <span className="muted"> → {ts(m.to)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </Card>

      {workflow.submissions.length > 0 ? (
        <Card>
          <div className="card-head">
            <h3>{t('submissions')}</h3>
          </div>
          <div className="wf-body" data-testid="wf-submissions">
            {[...workflow.submissions].reverse().map((s) => (
              <div className="wf-rev" key={s.id} data-testid={`wf-rev-${s.revision}`}>
                <div className="row">
                  <b>{t('revision', { n: s.revision })}</b>
                  <Badge tone="gray">
                    <Icon name="lock" size={12} /> {t('frozen')}
                  </Badge>
                  <span className="muted">
                    {who(s.submittedBy)} · {f.date(s.submittedAt)}
                  </span>
                </div>
                {s.note ? <p>{s.note}</p> : null}
                <div className="row wf-files">
                  {s.items.map((i) => (
                    <span className="tag" key={i.id}>
                      {i.fileName}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      <Card>
        <div className="card-head">
          <h3>{t('history')}</h3>
        </div>
        <ol className="wf-tl" data-testid="wf-history">
          {workflow.history.map((h) => (
            <li key={h.id}>
              <b>{who(h.actor)}</b> {t(`action.${h.action}`)}{' '}
              <span className="muted">
                {h.from ? `${ts(h.from)} → ` : ''}
                {ts(h.to)} · {f.date(h.createdAt)}
              </span>
              {h.reason ? <div className="wf-reason">{h.reason}</div> : null}
            </li>
          ))}
        </ol>
      </Card>

      {pending ? (
        <FormModal
          title={t(`action.${pending.action}`)}
          submitLabel={t(`action.${pending.action}`)}
          valid={reason.trim().length > 0}
          onClose={() => setPending(null)}
          onSubmit={() => move(pending, reason)}
        >
          <label className="col" style={{ gap: 6 }}>
            <span>{t('reason')}</span>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={4}
              data-testid="wf-reason"
              dir={ar ? 'rtl' : 'ltr'}
            />
          </label>
        </FormModal>
      ) : null}

      {submitOpen ? (
        <FormModal
          title={t('submitForReview')}
          submitLabel={t('submitRevision', { n: workflow.revision + 1 })}
          valid={allDone && (picked.length > 0 || note.trim().length > 0)}
          onClose={() => setSubmitOpen(false)}
          onSubmit={async () => {
            const res = await submitTaskAction(workflow.taskId, {
              expectedVersion: workflow.version,
              ...(note.trim() ? { note: note.trim() } : {}),
              fileIds: picked,
            });
            if (!res.ok) return errorText(res.error.code);
            setNote('');
            toast(t('submitted'), { tone: 'green', icon: 'check' });
            refresh();
            return null;
          }}
        >
          <label className="col" style={{ gap: 6 }}>
            <span>{t('note')}</span>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              data-testid="wf-note"
              dir="auto"
            />
            <span className="muted">{t('noteHint')}</span>
          </label>
          <div className="col" style={{ gap: 6 }}>
            <b>{t('criteria')}</b>
            {acceptance.map((a) => (
              <div key={a.id}>
                <Icon name={a.done ? 'check' : 'x'} size={14} /> {a.text}
              </div>
            ))}
            {!allDone ? <div className="muted">{t('criteriaIncomplete')}</div> : null}
          </div>
          <div className="col" style={{ gap: 6 }}>
            <b>{t('files')}</b>
            {files === null ? <span className="muted">{t('loading')}</span> : null}
            {files?.length === 0 ? <span className="muted">{t('noFiles')}</span> : null}
            {files?.map((x) => (
              <label key={x.id} className="row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  data-testid={`wf-file-${x.id}`}
                  checked={picked.includes(x.id)}
                  onChange={(e) =>
                    setPicked(
                      e.target.checked ? [...picked, x.id] : picked.filter((p) => p !== x.id),
                    )
                  }
                />
                {x.fileName}
              </label>
            ))}
            {/* The deliverable can be attached right here: once the scan reports it clean it is listed and picked. */}
            <FileUpload
              resourceType="task"
              resourceId={workflow.taskId}
              label={t('uploadDeliverable')}
              testId="wf-upload"
              onClean={(file) => {
                setFiles((prev) => [...(prev ?? []).filter((f) => f.id !== file.id), file]);
                setPicked((prev) => (prev.includes(file.id) ? prev : [...prev, file.id]));
              }}
            />
          </div>
        </FormModal>
      ) : null}
    </div>
  );
}
