'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Drawer,
  Field,
  Input,
  Progress,
  Textarea,
  useToast,
  type BadgeTone,
} from '@plan/ui';
import { Select } from '../controls';
import {
  linkOutputAction,
  reopenStageAction,
  requestTailoringAction,
  setCriterionAction,
  stageCommandAction,
  unlinkOutputAction,
} from '../../app/(shell)/projects/[id]/procedure/actions';
import type { ActionResult } from '../../lib/api/org';
import type { OutputLink, ProcedureStage, ProjectProcedure } from '../../lib/api/procedures';
import { procedureErrorMessage } from './errors';

const TONE: Record<string, BadgeTone> = {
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

/** The Procedure tab: progress and status line, phases with their stages and gates, the stage drawer. */
export function ProcedureView({
  procedure: initial,
  people,
  locale,
}: {
  procedure: ProjectProcedure;
  people: Record<string, string>;
  locale: Locale;
}) {
  const t = useTranslations('procedures.tab');
  const tr = useTranslations('procedures.roles');
  const router = useRouter();
  const toast = useToast();
  const [p, setP] = useState(initial);
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tailoring, setTailoring] = useState(false);
  const [requested, setRequested] = useState(false);
  const name = (x: { name: string; nameAr: string | null }) =>
    locale === 'ar' && x.nameAr ? x.nameAr : x.name;
  const roleName = (key: string) => (tr.has(key) ? tr(key as 'project_owner') : key);
  const owner = (s: ProcedureStage) =>
    (s.assigneeMembershipId && people[s.assigneeMembershipId]) || roleName(s.ownerRole);

  const run = async (fn: () => Promise<ActionResult<ProjectProcedure>>): Promise<boolean> => {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) {
      toast(
        procedureErrorMessage(res.error, (k, v) => t(k as 'failed', v), roleName, locale),
        { tone: 'red', icon: 'alert' },
      );
      return false;
    }
    setP(res.data);
    router.refresh();
    return true;
  };

  const line = p.progress.statusLine[locale];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      toast(t('copied'), { tone: 'green', icon: 'check' });
    } catch {
      toast(t('copyFailed'), { tone: 'red', icon: 'alert' });
    }
  };
  const current = p.stages.find((s) => s.code === openCode) ?? null;

  return (
    <div className="stack" data-testid="procedure-view">
      <Card>
        <div className="pc-head">
          <div
            className="pc-score"
            data-testid="procedure-progress"
            data-value={p.progress.progress}
          >
            <b>{p.progress.progress}%</b>
            <span className="muted">{t('progress')}</span>
          </div>
          <div className="pc-line">
            <Progress value={p.progress.progress / 100} brand label={t('progress')} />
            <p data-testid="status-line">{line}</p>
            <div className="row wrap gap-sm">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void copy()}
                data-testid="copy-status-line"
              >
                {t('copy')}
              </Button>
              {p.primaryCode ? <Badge>{p.primaryCode}</Badge> : null}
              {p.hybridCodes.map((c) => (
                <Badge key={c} tone="violet">
                  {c}
                </Badge>
              ))}
            </div>
          </div>
        </div>
        {p.progress.tracks.length ? (
          <div className="pc-tracks" data-testid="build-tracks">
            <h3>{t('tracks')}</h3>
            {p.progress.tracks.map((tk) => (
              <div key={tk.track} className="pc-track" data-track={tk.track}>
                <span>{tk.track}</span>
                <Progress value={tk.total ? tk.closed / tk.total : 0} label={tk.track} />
                <span className="muted">
                  {tk.closed}/{tk.total}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      {p.phases.map((ph) => (
        <section key={ph.id} className="pc-phase" aria-label={name(ph)}>
          <h2>{name(ph)}</h2>
          <ul className="pc-rows">
            {p.stages
              .filter((s) => s.phaseId === ph.id)
              .map((s) =>
                s.kind === 'gate' ? (
                  <li
                    key={s.code}
                    className="pc-row pc-gate"
                    data-testid={`gate-${s.code}`}
                    data-status={s.status}
                  >
                    <span className="pc-code">{s.code}</span>
                    <span className="pc-name">{name(s)}</span>
                    <Badge tone={TONE[s.status] ?? 'gray'}>
                      {t(`status.${s.status}` as 'status.locked')}
                    </Badge>
                    {s.approvalRequestId ? (
                      <a
                        className="pc-link"
                        data-testid={`gate-link-${s.code}`}
                        href={`/approvals/requests/${encodeURIComponent(s.approvalRequestId)}`}
                      >
                        {t('openApproval')}
                      </a>
                    ) : null}
                    {s.rejectionReason ? (
                      <span className="muted pc-why">{s.rejectionReason}</span>
                    ) : null}
                  </li>
                ) : (
                  <li key={s.code} className="pc-row" data-status={s.status}>
                    <button
                      type="button"
                      className="pc-open"
                      onClick={() => setOpenCode(s.code)}
                      data-testid={`stage-${s.code}`}
                      data-status={s.status}
                    >
                      <span className="pc-code">{s.code}</span>
                      <span className="pc-name">{name(s)}</span>
                      <span className="muted pc-weight">{s.weight}%</span>
                      <span className="muted pc-owner">{owner(s)}</span>
                      <Badge tone={TONE[s.status] ?? 'gray'}>
                        {t(`status.${s.status}` as 'status.locked')}
                      </Badge>
                    </button>
                  </li>
                ),
              )}
          </ul>
        </section>
      ))}

      {p.can.manage || p.tailoring.length ? (
        <Card>
          <div className="row wrap gap-sm pc-tailor-head">
            <h2>{t('tailoring')}</h2>
            {p.can.manage ? (
              <Button size="sm" onClick={() => setTailoring(true)} data-testid="request-tailoring">
                {t('requestTailoring')}
              </Button>
            ) : null}
          </div>
          {requested ? (
            <p className="muted" data-testid="tailoring-requested">
              {t('tailoringRequested')}{' '}
              <a className="pc-link" href={`/projects/${encodeURIComponent(p.projectId)}/risks`}>
                {t('openChangeRequests')}
              </a>
            </p>
          ) : null}
          {!p.tailoring.length && !requested ? <p className="muted">{t('noTailoring')}</p> : null}
          {p.tailoring.length ? (
            <ul className="pc-log" data-testid="tailoring-log">
              {p.tailoring.map((l) => (
                <li key={l.id}>
                  <b>{t(`action.${l.action}` as 'action.merge')}</b>{' '}
                  {describeTailoring(l.payload, (k, v) => t(k as 'logInto', v))} —{' '}
                  <span className="muted">{l.reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </Card>
      ) : null}

      {tailoring ? (
        <TailoringDrawer
          procedure={p}
          locale={locale}
          onClose={() => setTailoring(false)}
          onRequested={() => {
            setTailoring(false);
            setRequested(true);
            toast(t('tailoringRequested'), { tone: 'green', icon: 'check' });
          }}
        />
      ) : null}

      {current ? (
        <StageDrawer
          key={current.code}
          stage={current}
          projectId={p.projectId}
          canWork={p.can.work}
          canManage={p.can.manage}
          roleLabel={roleName(current.ownerRole)}
          busy={busy}
          locale={locale}
          run={run}
          onClose={() => setOpenCode(null)}
        />
      ) : null}
    </div>
  );
}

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

/** Why an output link cannot be saved yet (a `procedures.tab` key), or null when it may be sent. */
export function linkProblem(
  kind: OutputLink['linkKind'],
  value: string,
): 'linkEmpty' | 'linkHttps' | null {
  if (!value) return 'linkEmpty';
  if (kind === 'url' && !/^https:\/\/\S+$/i.test(value)) return 'linkHttps';
  return null;
}

/** "Request tailoring": pick merges and a reason; the request becomes a change request decided by approvers. */
function TailoringDrawer({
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
  if (typeof o.fromCode === 'string') return `+${o.fromCode}`;
  return '';
}

function StageDrawer({
  stage: s,
  projectId,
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
  const [reason, setReason] = useState('');
  const [linking, setLinking] = useState<string | null>(null);
  const [kind, setKind] = useState<OutputLink['linkKind']>('url');
  const [target, setTarget] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const working = s.status === 'open' || s.status === 'in_progress';
  // Members who may work on stages in general, but not on this one (another role owns it), see why instead.
  const act = canWork && s.canAct;
  const text = (a: string, b: string) => (locale === 'ar' ? b : a);

  const link = async (key: string) => {
    const value = target.trim();
    // Say why instead of a silently disabled button: empty, or not an https address.
    const problem = linkProblem(kind, value);
    if (problem) {
      setLinkError(t(problem));
      return;
    }
    setLinkError(null);
    const body: OutputLink =
      kind === 'url'
        ? { linkKind: 'url', url: value }
        : kind === 'knowledge'
          ? { linkKind: 'knowledge', knowledgePageId: value }
          : { linkKind: 'file', fileId: value };
    if (await run(() => linkOutputAction(projectId, s.code, key, body))) {
      setLinking(null);
      setTarget('');
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`${s.code} ${text(s.name, s.nameAr)}`}
      footer={
        <div className="row wrap gap-sm">
          {canWork && s.status === 'open' ? (
            <Button
              disabled={busy || !act || Boolean(s.blockedBy)}
              onClick={() => void run(() => stageCommandAction(projectId, s.code, 'start'))}
              data-testid="stage-start"
            >
              {t('start')}
            </Button>
          ) : null}
          {canWork && working ? (
            <Button
              variant="primary"
              disabled={busy || !act || s.missing.length > 0 || Boolean(s.blockedBy)}
              onClick={() => void run(() => stageCommandAction(projectId, s.code, 'complete'))}
              data-testid="stage-complete"
            >
              {t('markDone')}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="stack" data-testid="stage-drawer" data-code={s.code} data-status={s.status}>
        <p>
          <Badge tone={TONE[s.status] ?? 'gray'}>
            {t(`status.${s.status}` as 'status.locked')}
          </Badge>{' '}
          <span className="muted">{t('weight', { weight: s.weight })}</span>
        </p>
        {s.blockedBy ? (
          <p className="pc-warn" role="status" data-testid="stage-blocked">
            {t('blockedBy', { code: s.blockedBy })}
          </p>
        ) : null}
        {canWork && !s.canAct && working ? (
          <p className="pc-warn" role="status" data-testid="stage-not-owner">
            {t('notOwner', { role: roleLabel })}
          </p>
        ) : null}
        {s.rejectionReason ? (
          <p className="pc-warn" role="status">
            {t('returned', { reason: s.rejectionReason })}
          </p>
        ) : null}
        {s.reopenReason && s.status === 'in_progress' ? (
          <p className="muted">{t('reopened', { reason: s.reopenReason })}</p>
        ) : null}

        <h3>{t('criteria')}</h3>
        <ul className="pc-check">
          {s.criteria.map((c) => (
            <li key={c.key}>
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

        <h3>{t('outputs')}</h3>
        <ul className="pc-outputs">
          {s.outputs.map((o) => (
            <li key={o.key} data-testid={`output-${o.key}`} data-linked={o.linkKind ? 'yes' : 'no'}>
              <div className="row wrap gap-sm">
                <b>{text(o.name, o.nameAr)}</b>
                {o.required ? <Badge tone="amber">{t('required')}</Badge> : null}
                {o.linkKind === 'url' && o.url ? (
                  <a href={o.url} target="_blank" rel="noreferrer noopener" className="pc-link">
                    {o.url}
                  </a>
                ) : o.linkKind === 'knowledge' && o.knowledgeDocumentId ? (
                  <a href={`/knowledge/${o.knowledgeDocumentId}`} className="pc-link">
                    {t('knowledgePage')}
                  </a>
                ) : o.linkKind === 'file' ? (
                  <span className="muted">{t('fileLinked')}</span>
                ) : null}
                {act && working && o.linkKind ? (
                  <Button
                    size="sm"
                    icon="x"
                    disabled={busy}
                    onClick={() => void run(() => unlinkOutputAction(projectId, s.code, o.key))}
                    data-testid={`unlink-${o.key}`}
                  >
                    {t('unlink')}
                  </Button>
                ) : null}
                {act && working && !o.linkKind && linking !== o.key ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      setLinking(o.key);
                      setKind('url');
                      setTarget('');
                    }}
                    data-testid={`link-${o.key}`}
                  >
                    {t('link')}
                  </Button>
                ) : null}
              </div>
              {linking === o.key ? (
                <div className="pc-linker">
                  <Field label={t('linkKind')}>
                    <Select
                      value={kind}
                      onChange={(v) => setKind(v as OutputLink['linkKind'])}
                      options={[
                        { value: 'url', label: t('kind.url') },
                        { value: 'knowledge', label: t('kind.knowledge') },
                        { value: 'file', label: t('kind.file') },
                      ]}
                      testId="link-kind"
                    />
                  </Field>
                  <Field label={kind === 'url' ? t('url') : t('targetId')}>
                    <Input
                      value={target}
                      onChange={(e) => {
                        setTarget(e.target.value);
                        setLinkError(null);
                      }}
                      placeholder={kind === 'url' ? 'https://' : ''}
                      data-testid="link-target"
                      aria-invalid={linkError ? true : undefined}
                    />
                  </Field>
                  {linkError ? (
                    <p className="pc-warn" role="alert" data-testid="link-error">
                      {linkError}
                    </p>
                  ) : null}
                  <div className="row gap-sm">
                    <Button
                      variant="dark"
                      disabled={busy}
                      onClick={() => void link(o.key)}
                      data-testid="link-save"
                    >
                      {t('save')}
                    </Button>
                    <Button variant="ghost" onClick={() => setLinking(null)}>
                      {t('cancel')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>

        {s.missing.length && working ? (
          <div className="pc-missing" data-testid="stage-missing">
            <b>{t('missing')}</b>
            <ul>
              {s.missing.map((m) => {
                const [what, key] = m.split(':');
                const c = s.criteria.find((x) => x.key === key);
                const o = s.outputs.find((x) => x.key === key);
                return (
                  <li key={m}>
                    {what === 'criterion' && c
                      ? text(c.text, c.textAr)
                      : o
                        ? text(o.name, o.nameAr)
                        : m}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {canManage && s.status === 'done' ? (
          <div className="pc-reopen">
            <Field label={t('reopenReason')}>
              <Textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={2}
                data-testid="reopen-reason"
              />
            </Field>
            <Button
              variant="danger"
              disabled={busy || reason.trim().length < 3}
              onClick={() => void run(() => reopenStageAction(projectId, s.code, reason.trim()))}
              data-testid="stage-reopen"
            >
              {t('reopen')}
            </Button>
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}
