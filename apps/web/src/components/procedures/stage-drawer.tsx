'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Badge,
  Button,
  Checkbox,
  Drawer,
  Field,
  Icon,
  Progress,
  Textarea,
  useToast,
  type BadgeTone,
} from '@plan/ui';
import {
  linkOutputAction,
  reopenStageAction,
  requestTailoringAction,
  setCriterionAction,
  stageCommandAction,
  unlinkOutputAction,
} from '../../app/(shell)/projects/[id]/procedure/actions';
import type { ActionResult } from '../../lib/api/org';
import type { ProcedureStage, ProjectProcedure } from '../../lib/api/procedures';
import { useFormat } from '../../lib/use-format';
import { OutputLinker, OutputTarget } from './output-link';
import { Note, SectionHead } from './panel-parts';

export const STAGE_TONE: Record<string, BadgeTone> = {
  locked: 'gray',
  open: 'blue',
  in_progress: 'amber',
  awaiting_signoff: 'violet',
  done: 'green',
  merged: 'gray',
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
};

type Locale = 'en' | 'ar';

/** The merges the procedure allows after creation (PDF p.14). */
const MERGES = [
  { from: 'S4', to: 'S3' },
  { from: 'S10', to: 'internal_demo' },
] as const;

/**
 * The label of an allowed merge, with the stage names taken from the project's own procedure (never hard-coded):
 * "Merge S4 Architecture and framework into S3 High-level design — a small site".
 */
export function mergeLabel(
  merge: { from: string; to: string },
  stages: Pick<ProcedureStage, 'code' | 'name' | 'nameAr'>[],
  locale: Locale,
  t: (key: string, values: Record<string, string>) => string,
): string {
  const named = (code: string) => {
    const s = stages.find((x) => x.code === code);
    if (!s) return code;
    return `${code} ${locale === 'ar' ? s.nameAr || s.name : s.name}`;
  };
  return t(`merge.${merge.from}`, { from: named(merge.from), to: named(merge.to) });
}

/** "Request tailoring": pick merges and a reason; the request becomes a change request decided by approvers. */
export function TailoringDrawer({
  procedure: p,
  locale,
  onClose,
  onRequested,
}: {
  procedure: ProjectProcedure;
  locale: Locale;
  onClose: () => void;
  onRequested: () => void;
}) {
  const t = useTranslations('procedures.tab');
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const available = MERGES.filter((m) => {
    const s = p.stages.find((x) => x.code === m.from && x.kind === 'stage');
    return s && s.status !== 'done' && s.status !== 'merged';
  });
  const submit = async () => {
    setBusy(true);
    const res = await requestTailoringAction(
      p.projectId,
      available
        .filter((m) => picked.includes(m.from))
        .map((m) => ({ kind: 'merge' as const, from: m.from, to: m.to })),
      reason.trim(),
    );
    setBusy(false);
    if (!res.ok) {
      toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
      return;
    }
    onRequested();
  };
  return (
    <Drawer
      open
      onClose={onClose}
      title={t('requestTailoring')}
      closeLabel={t('close')}
      footer={
        <Button
          variant="primary"
          disabled={busy || picked.length === 0 || reason.trim().length < 3}
          onClick={() => void submit()}
          data-testid="tailoring-submit"
        >
          {t('sendForApproval')}
        </Button>
      }
    >
      <div className="stack" data-testid="tailoring-drawer">
        <p className="muted">{t('tailoringHelp')}</p>
        {available.length ? (
          <div className="stack">
            {available.map((m) => (
              <Checkbox
                key={m.from}
                label={mergeLabel(m, p.stages, locale, (k, v) => t(k as 'merge.S4', v))}
                checked={picked.includes(m.from)}
                onChange={(e) =>
                  setPicked((cur) =>
                    e.target.checked ? [...cur, m.from] : cur.filter((c) => c !== m.from),
                  )
                }
                data-testid={`tailor-${m.from}`}
              />
            ))}
          </div>
        ) : (
          <p className="muted" data-testid="tailoring-none">
            {t('noMergesLeft')}
          </p>
        )}
        <Field label={t('tailoringReason')}>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            data-testid="tailoring-reason"
          />
        </Field>
      </div>
    </Drawer>
  );
}

/** The tailoring-log detail: "S4 into S3", "S10 into an internal demo" — never a raw target key. */
export function describeTailoring(
  payload: unknown,
  t: (key: string, values?: Record<string, string>) => string,
): string {
  if (!payload || typeof payload !== 'object') return '';
  const o = payload as Record<string, unknown>;
  if (typeof o.from === 'string' && typeof o.to === 'string') {
    const to = /^S\d+$/.test(o.to) ? o.to : o.to === 'internal_demo' ? t('logInternalDemo') : o.to;
    return t('logInto', { from: o.from, to });
  }
  if (typeof o.code === 'string' && typeof o.after === 'string') {
    return t('logAdded', { code: o.code, after: o.after });
  }
  if (typeof o.fromCode === 'string') return `+${o.fromCode}`;
  return '';
}

/**
 * What a stage asks for before it can be marked done: its exit criteria and its outputs, each ticked or linked in
 * place, with how much is left at the top and the stage's own actions at the bottom.
 */
export function StageDrawer({
  stage: s,
  projectId,
  owner,
  people,
  canWork,
  canManage,
  roleLabel,
  busy,
  locale,
  run,
  onClose,
}: {
  stage: ProcedureStage;
  projectId: string;
  /** Who the stage belongs to: a person, or the role when nobody holds it. */
  owner: string;
  people: Record<string, string>;
  canWork: boolean;
  canManage: boolean;
  /** The stage owner role in words, for the "only the owner may work on it" reason. */
  roleLabel: string;
  busy: boolean;
  locale: Locale;
  run: (fn: () => Promise<ActionResult<ProjectProcedure>>) => Promise<boolean>;
  onClose: () => void;
}) {
  const t = useTranslations('procedures.tab');
  const f = useFormat();
  const [reason, setReason] = useState('');
  const [reopening, setReopening] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);
  const working = s.status === 'open' || s.status === 'in_progress';
  // Members who may work on stages in general, but not on this one (another role owns it), see why instead.
  const act = canWork && s.canAct;
  const text = (a: string, b: string) => (locale === 'ar' ? b || a : a);
  const checked = s.criteria.filter((c) => c.checked).length;
  const linked = s.outputs.filter((o) => o.linkKind).length;
  const needed = s.criteria.length + s.outputs.filter((o) => o.required).length;
  const left = s.missing.length;
  const doneBy = s.completedByMembershipId ? people[s.completedByMembershipId] : undefined;

  const reopen = async () => {
    if (await run(() => reopenStageAction(projectId, s.code, reason.trim()))) {
      setReopening(false);
      setReason('');
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`${s.code} ${text(s.name, s.nameAr)}`}
      closeLabel={t('close')}
      subtitle={
        <>
          <Badge tone={STAGE_TONE[s.status] ?? 'gray'}>
            {t(`status.${s.status}` as 'status.locked')}
          </Badge>
          <span>
            <bdi>{owner}</bdi>
          </span>
          <span>{t('weight', { weight: s.weight })}</span>
        </>
      }
      footer={
        canWork && working ? (
          <>
            {s.status === 'open' ? (
              <Button
                disabled={busy || !act || Boolean(s.blockedBy)}
                onClick={() => void run(() => stageCommandAction(projectId, s.code, 'start'))}
                data-testid="stage-start"
              >
                {t('start')}
              </Button>
            ) : null}
            <Button
              variant="primary"
              disabled={busy || !act || left > 0 || Boolean(s.blockedBy)}
              onClick={() => void run(() => stageCommandAction(projectId, s.code, 'complete'))}
              data-testid="stage-complete"
            >
              {t('markDone')}
            </Button>
          </>
        ) : canManage && s.status === 'done' ? (
          reopening ? (
            <>
              <Button variant="ghost" onClick={() => setReopening(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={busy || reason.trim().length < 3}
                onClick={() => void reopen()}
                data-testid="stage-reopen"
              >
                {t('reopen')}
              </Button>
            </>
          ) : (
            <Button onClick={() => setReopening(true)} data-testid="stage-reopen-open">
              {t('reopen')}
            </Button>
          )
        ) : undefined
      }
    >
      <div className="rq" data-testid="stage-drawer" data-code={s.code} data-status={s.status}>
        {s.blockedBy ? (
          <Note icon="lock" testId="stage-blocked">
            {t('blockedBy', { code: s.blockedBy })}
          </Note>
        ) : null}
        {canWork && !s.canAct && working ? (
          <Note icon="lock" testId="stage-not-owner">
            {t('notOwner', { role: roleLabel })}
          </Note>
        ) : null}
        {s.rejectionReason ? (
          <Note icon="alert" tone="warn">
            {t('returned', { reason: s.rejectionReason })}
          </Note>
        ) : null}
        {s.reopenReason && s.status === 'in_progress' ? (
          <Note icon="history">{t('reopened', { reason: s.reopenReason })}</Note>
        ) : null}
        {s.status === 'done' && s.completedAt ? (
          <Note icon="check">
            {doneBy
              ? t('doneBy', { name: doneBy, date: f.date(s.completedAt) })
              : t('doneOn', { date: f.date(s.completedAt) })}
          </Note>
        ) : null}

        {working && needed ? (
          <div className="rq-progress">
            <div className="rq-progress-line">
              {left ? (
                <b data-testid="stage-missing">{t('left', { count: left })}</b>
              ) : (
                <b data-testid="stage-ready">{t('ready')}</b>
              )}
              <span className="muted">{t('ofTotal', { done: needed - left, total: needed })}</span>
            </div>
            <Progress value={(needed - left) / needed} brand label={t('requirements')} />
          </div>
        ) : null}

        {s.criteria.length ? (
          <section>
            <SectionHead title={t('criteria')} done={checked} total={s.criteria.length} />
            <ul className="rq-list">
              {s.criteria.map((c) => (
                <li key={c.key} className="rq-check" data-done={c.checked || undefined}>
                  <Checkbox
                    label={text(c.text, c.textAr)}
                    checked={c.checked}
                    disabled={!act || !working || busy}
                    onChange={(e) =>
                      void run(() => setCriterionAction(projectId, s.code, c.key, e.target.checked))
                    }
                    data-testid={`criterion-${c.key}`}
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {s.outputs.length ? (
          <section>
            <SectionHead title={t('outputs')} done={linked} total={s.outputs.length} />
            <ul className="rq-list">
              {s.outputs.map((o) => {
                const name = text(o.name, o.nameAr);
                return (
                  <li
                    key={o.key}
                    data-testid={`output-${o.key}`}
                    data-linked={o.linkKind ? 'yes' : 'no'}
                  >
                    <div className="rq-row">
                      <span className="rq-mark" data-done={o.linkKind ? true : undefined}>
                        {o.linkKind ? <Icon name="check" size={12} /> : null}
                      </span>
                      <div className="rq-main">
                        <span className="rq-name">{name}</span>
                        {o.linkKind ? (
                          <OutputTarget output={o} />
                        ) : (
                          <span className="rq-sub">{t(o.required ? 'required' : 'optional')}</span>
                        )}
                      </div>
                      {act && working && o.linkKind ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          icon="x"
                          aria-label={t('unlinkNamed', { name })}
                          title={t('unlink')}
                          disabled={busy}
                          onClick={() =>
                            void run(() => unlinkOutputAction(projectId, s.code, o.key))
                          }
                          data-testid={`unlink-${o.key}`}
                        />
                      ) : null}
                      {act && working && !o.linkKind && linking !== o.key ? (
                        <Button
                          size="sm"
                          icon="plus"
                          aria-label={t('linkNamed', { name })}
                          onClick={() => setLinking(o.key)}
                          data-testid={`link-${o.key}`}
                        >
                          {t('link')}
                        </Button>
                      ) : null}
                    </div>
                    {linking === o.key && !o.linkKind ? (
                      <OutputLinker
                        projectId={projectId}
                        busy={busy}
                        onCancel={() => setLinking(null)}
                        onSave={async (link) => {
                          if (await run(() => linkOutputAction(projectId, s.code, o.key, link)))
                            setLinking(null);
                        }}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {reopening && s.status === 'done' ? (
          <Field label={t('reopenReason')}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              autoFocus
              data-testid="reopen-reason"
            />
          </Field>
        ) : null}
      </div>
    </Drawer>
  );
}

/** What was tailored after creation, and why. Renders nothing while the log is empty. */
export function TailoringLog({ entries }: { entries: ProjectProcedure['tailoring'] }) {
  const t = useTranslations('procedures.tab');
  if (!entries.length) return null;
  return (
    <details>
      <summary className="muted">{t('tailoring')}</summary>
      <ul className="pc-log" data-testid="tailoring-log">
        {entries.map((l) => (
          <li key={l.id}>
            <b>{t(`action.${l.action}` as 'action.merge')}</b>{' '}
            {describeTailoring(l.payload, (k, v) => t(k as 'logInto', v))}{' '}
            <span className="muted">{l.reason}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
