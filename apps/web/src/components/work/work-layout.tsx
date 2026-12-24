'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button, Progress, useToast } from '@plan/ui';
import {
  applyStarterPlanAction,
  stageCommandAction,
} from '../../app/(shell)/projects/[id]/procedure/actions';
import { updateTaskAction } from '../../app/(shell)/tasks/actions';
import type { ActionResult } from '../../lib/api/org';
import type { ProcedureStage, ProjectProcedure } from '../../lib/api/procedures';
import type { ViewFilters } from '../../lib/api/saved-views';
import { Select } from '../controls';
import { procedureErrorMessage } from '../procedures/errors';
import { GateDrawer } from '../procedures/gate-drawer';
import { StageDrawer, STAGE_TONE, TailoringDrawer, TailoringLog } from '../procedures/stage-drawer';
import { toQuery } from '../project-views/view-logic';
import { ExtraStagesDrawer } from './extra-stages';
import { TASK_DRAG_TYPE, WorkStageProvider } from './work-context';
import { NO_STAGE, stageForNewTask, type StageCount } from './work-logic';

export type WorkView = 'board' | 'list' | 'backlog' | 'calendar';

/**
 * The Work page: the delivery stages at the side and the project's tasks beside them. Picking a stage filters the
 * tasks in place (the stage lives in the URL), and a task dropped on a stage moves to it.
 */
export function WorkLayout({
  projectId,
  procedure: initial,
  people,
  locale,
  view,
  filters,
  counts,
  total,
  canAssign,
  canPrepare,
  children,
}: {
  projectId: string;
  procedure: ProjectProcedure;
  people: Record<string, string>;
  locale: 'en' | 'ar';
  view: WorkView;
  filters: ViewFilters;
  counts: Record<string, StageCount>;
  total: number;
  /** The caller may edit tasks and the project is not archived. */
  canAssign: boolean;
  /** The caller may add the suggested plan (tasks, risks, sprints, milestones). */
  canPrepare: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('work');
  const tp = useTranslations('procedures.tab');
  const tr = useTranslations('procedures.roles');
  const router = useRouter();
  const toast = useToast();
  const [p, setP] = useState(initial);
  useEffect(() => setP(initial), [initial]);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [gateCode, setGateCode] = useState<string | null>(null);
  const [tailoring, setTailoring] = useState(false);
  const [extra, setExtra] = useState(false);
  const [over, setOver] = useState<string | null>(null);

  const stage = filters.stage ?? null;
  const name = (x: { name: string; nameAr: string | null }) =>
    locale === 'ar' && x.nameAr ? x.nameAr : x.name;
  const roleName = (key: string) => (tr.has(key) ? tr(key as 'project_owner') : key);
  const current = p.stages.find((s) => s.code === stage && s.kind === 'stage') ?? null;
  const holder = (s: ProcedureStage) => {
    const id =
      s.assigneeMembershipId ?? p.roles.find((r) => r.role === s.ownerRole)?.membershipId ?? null;
    return (id && people[id]) || roleName(s.ownerRole);
  };
  const gate = p.stages.find((s) => s.code === gateCode && s.kind === 'gate') ?? null;
  const waiting = p.stages.filter((s) => s.kind === 'gate' && s.canDecide);
  const href = (code: string | null) => {
    const q = toQuery({ ...filters, stage: code ?? undefined });
    return `/projects/${encodeURIComponent(projectId)}/${view}${q ? `?${q}` : ''}`;
  };

  const run = async (fn: () => Promise<ActionResult<ProjectProcedure>>): Promise<boolean> => {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) {
      toast(
        procedureErrorMessage(res.error, (k, v) => tp(k as 'failed', v), roleName, locale),
        { tone: 'red', icon: 'alert' },
      );
      return false;
    }
    setP(res.data);
    router.refresh();
    return true;
  };

  const hasStageTasks = Object.keys(counts).some((k) => k !== NO_STAGE);
  const prepare = async () => {
    setBusy(true);
    const res = await applyStarterPlanAction(projectId, locale);
    setBusy(false);
    if (res.ok) toast(t('starter.done', { ...res.data }), { tone: 'green', icon: 'check' });
    else toast(t('starter.failed'), { tone: 'red', icon: 'alert' });
    router.refresh();
  };

  const context = useMemo(
    () => ({
      stage: stageForNewTask(stage),
      assign: canAssign
        ? async (task: { id: string; version: number }, to: string | null) => {
            const res = await updateTaskAction(task.id, {
              expectedVersion: task.version,
              stageCode: to,
            });
            if (res.ok)
              toast(
                to
                  ? t('moved', { code: res.data.code, stage: to })
                  : t('movedOut', { code: res.data.code }),
                { tone: 'green', icon: 'check' },
              );
            else toast(t('moveFailed'), { tone: 'red', icon: 'alert' });
            router.refresh();
          }
        : null,
    }),
    [stage, canAssign, router, t, toast],
  );

  const dropProps = (code: string) =>
    context.assign
      ? {
          'data-stage-drop': code,
          'data-over': over === code || undefined,
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer.types.includes(TASK_DRAG_TYPE)) return;
            e.preventDefault();
            setOver(code);
          },
          onDragLeave: () => setOver((c) => (c === code ? null : c)),
          onDrop: (e: DragEvent) => {
            const raw = e.dataTransfer.getData(TASK_DRAG_TYPE);
            setOver(null);
            if (!raw) return;
            e.preventDefault();
            const [id, version] = raw.split('|');
            if (id) void context.assign?.({ id, version: Number(version) }, stageForNewTask(code));
          },
        }
      : {};

  const count = (code: string) => {
    const c = counts[code];
    return c ? `${c.done}/${c.total}` : '';
  };
  const entry = (code: string | null, label: string, body: ReactNode, status?: string) => (
    <Link
      href={href(code)}
      scroll={false}
      className="wk-item"
      aria-current={stage === code ? 'true' : undefined}
      aria-label={label}
      data-status={status}
      data-testid={`stage-${code ?? 'all'}`}
      {...(code ? dropProps(code) : {})}
    >
      {body}
    </Link>
  );

  const options = [
    ...p.stages
      .filter((s) => s.kind === 'stage')
      .map((s) => ({ value: s.code, label: `${s.code} ${name(s)} ${count(s.code)}`.trim() })),
    { value: NO_STAGE, label: `${t('noStage')} ${count(NO_STAGE)}`.trim() },
  ];

  return (
    <WorkStageProvider value={context}>
      <div className="wk" data-testid="work">
        <aside className="wk-rail" aria-label={t('stages')}>
          <div className="wk-progress">
            <div className="row between">
              <span className="muted">{tp('progress')}</span>
              <b data-testid="procedure-progress" data-value={p.progress.progress}>
                {p.progress.progress}%
              </b>
            </div>
            <Progress value={p.progress.progress / 100} brand label={tp('progress')} />
          </div>
          <div className="wk-select">
            <Select
              aria-label={t('stages')}
              value={stage ?? ''}
              emptyOption={`${t('all')} (${total})`}
              options={options}
              testId="stage-select"
              onChange={(v) => router.push(href(v || null), { scroll: false })}
            />
          </div>
          <nav className="wk-list" aria-label={t('stages')}>
            {entry(
              null,
              t('all'),
              <>
                <span className="wk-name">{t('all')}</span>
                <span className="wk-count">{total}</span>
              </>,
            )}
            {p.phases.map((ph) => (
              <section key={ph.id} aria-label={name(ph)}>
                <h2 className="wk-phase">{name(ph)}</h2>
                <ul>
                  {p.stages
                    .filter((s) => s.phaseId === ph.id)
                    .map((s) => (
                      <li key={s.code}>
                        {s.kind === 'gate' ? (
                          <GateRow stage={s} name={name(s)} onOpen={() => setGateCode(s.code)} />
                        ) : (
                          entry(
                            s.code,
                            `${s.code} ${name(s)}, ${tp(`status.${s.status}` as 'status.open')}`,
                            <>
                              <span className="wk-dot" data-status={s.status} aria-hidden="true" />
                              <span className="wk-code">{s.code}</span>
                              <span className="wk-name">{name(s)}</span>
                              <span className="wk-count">{count(s.code)}</span>
                            </>,
                            s.status,
                          )
                        )}
                      </li>
                    ))}
                </ul>
              </section>
            ))}
            <div className="wk-rest">
              {entry(
                NO_STAGE,
                t('noStage'),
                <>
                  <span className="wk-name">{t('noStage')}</span>
                  <span className="wk-count">{counts[NO_STAGE]?.total ?? 0}</span>
                </>,
              )}
            </div>
          </nav>
          {p.can.manage || p.tailoring.length ? (
            <div className="wk-foot">
              {p.can.manage ? (
                <Button size="sm" onClick={() => setExtra(true)} data-testid="suggest-stages">
                  {t('extra.open')}
                </Button>
              ) : null}
              {p.can.manage ? (
                <Button
                  size="sm"
                  onClick={() => setTailoring(true)}
                  data-testid="request-tailoring"
                >
                  {tp('requestTailoring')}
                </Button>
              ) : null}
              <TailoringLog entries={p.tailoring} />
            </div>
          ) : null}
        </aside>

        <div className="wk-main">
          {!hasStageTasks && canPrepare ? (
            <section className="wk-bar" data-testid="starter-offer">
              <div className="wk-bar-id">
                <h2>{t('starter.title')}</h2>
                <p className="muted">{t('starter.text')}</p>
              </div>
              <Button
                variant="dark"
                loading={busy}
                onClick={() => void prepare()}
                data-testid="starter-apply"
              >
                {t('starter.apply')}
              </Button>
            </section>
          ) : null}
          {waiting.map((g) => (
            <section
              key={g.code}
              className="wk-bar"
              aria-label={`${g.code} ${name(g)}`}
              data-testid={`gate-waiting-${g.code}`}
            >
              <div className="wk-bar-id">
                <h2>
                  <span className="wk-code">{g.code}</span> {name(g)}
                </h2>
                <p className="muted">{tp('gate.yourTurn')}</p>
              </div>
              <Button size="sm" variant="dark" onClick={() => setGateCode(g.code)}>
                {tp('gate.review')}
              </Button>
            </section>
          ))}
          {current ? (
            <StageBar
              stage={current}
              title={name(current)}
              owner={holder(current)}
              projectId={projectId}
              tracks={current.code === 'S7' ? p.progress.tracks : []}
              canWork={p.can.work}
              busy={busy}
              onOpen={() => setDrawer(true)}
              onStart={() => void run(() => stageCommandAction(projectId, current.code, 'start'))}
              onDone={() => void run(() => stageCommandAction(projectId, current.code, 'complete'))}
            />
          ) : null}
          {children}
        </div>
      </div>
      {drawer && current ? (
        <StageDrawer
          key={current.code}
          stage={current}
          projectId={projectId}
          owner={holder(current)}
          people={people}
          canWork={p.can.work}
          canManage={p.can.manage}
          roleLabel={roleName(current.ownerRole)}
          busy={busy}
          locale={locale}
          run={run}
          onClose={() => setDrawer(false)}
        />
      ) : null}
      {gate ? (
        <GateDrawer
          key={gate.code}
          gate={gate}
          stages={p.stages.filter((s) => s.phaseId === gate.phaseId)}
          projectId={projectId}
          approver={holder(gate)}
          people={people}
          locale={locale}
          busy={busy}
          stageHref={href}
          run={run}
          onClose={() => setGateCode(null)}
        />
      ) : null}
      {extra ? (
        <ExtraStagesDrawer
          procedure={p}
          locale={locale}
          onClose={() => setExtra(false)}
          onAdded={(next, count) => {
            setExtra(false);
            setP(next);
            toast(t('extra.added', { count }), { tone: 'green', icon: 'check' });
            router.refresh();
          }}
        />
      ) : null}
      {tailoring ? (
        <TailoringDrawer
          procedure={p}
          locale={locale}
          onClose={() => setTailoring(false)}
          onRequested={() => {
            setTailoring(false);
            toast(tp('tailoringRequested'), { tone: 'green', icon: 'check' });
          }}
        />
      ) : null}
    </WorkStageProvider>
  );
}

function GateRow({
  stage: s,
  name,
  onOpen,
}: {
  stage: ProcedureStage;
  name: string;
  onOpen: () => void;
}) {
  const tp = useTranslations('procedures.tab');
  return (
    <button
      type="button"
      className="wk-item wk-gate"
      data-testid={`gate-${s.code}`}
      data-status={s.status}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      <span className="wk-dot" data-status={s.status} aria-hidden="true" />
      <span className="wk-code">{s.code}</span>
      <span className="wk-name">{name}</span>
      <span className="wk-count" data-yours={s.canDecide || undefined}>
        {s.canDecide ? tp('gate.yours') : tp(`status.${s.status}` as 'status.locked')}
      </span>
    </button>
  );
}

function StageBar({
  stage: s,
  title,
  owner,
  projectId,
  tracks,
  canWork,
  busy,
  onOpen,
  onStart,
  onDone,
}: {
  stage: ProcedureStage;
  title: string;
  owner: string;
  projectId: string;
  /** Finished and total build tasks per track; the build stage only. */
  tracks: ProjectProcedure['progress']['tracks'];
  canWork: boolean;
  busy: boolean;
  onOpen: () => void;
  onStart: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('work');
  const tp = useTranslations('procedures.tab');
  const act = canWork && s.canAct && !s.blockedBy;
  const checked = s.criteria.filter((c) => c.checked).length;
  const linked = s.outputs.filter((o) => o.linkKind).length;
  const working = s.status === 'open' || s.status === 'in_progress';
  return (
    <section className="wk-bar" aria-label={`${s.code} ${title}`} data-testid="stage-bar">
      <div className="wk-bar-id">
        <h2>
          <span className="wk-code">{s.code}</span> {title}
        </h2>
        <p className="muted">
          <Badge tone={STAGE_TONE[s.status] ?? 'gray'}>
            {tp(`status.${s.status}` as 'status.locked')}
          </Badge>{' '}
          {owner}
          {s.blockedBy ? ` · ${tp('blockedBy', { code: s.blockedBy })}` : ''}
        </p>
        {tracks.length ? (
          <ul className="wk-tracks" aria-label={tp('tracks')} data-testid="build-tracks">
            {tracks.map((x) => (
              <li key={x.track} data-track={x.track}>
                {x.track}{' '}
                <b>
                  {x.closed}/{x.total}
                </b>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="row wrap gap-sm">
        <Button size="sm" onClick={onOpen} data-testid="stage-details">
          {t('requirements', {
            done: checked + linked,
            total: s.criteria.length + s.outputs.length,
          })}
        </Button>
        {s.code === 'M1' || s.code === 'S12' ? (
          <Link
            className="btn btn-sm"
            href={`/studio?project=${encodeURIComponent(projectId)}`}
            data-testid="stage-studio"
          >
            {t('openStudio')}
          </Link>
        ) : null}
        {act && s.status === 'open' ? (
          <Button size="sm" disabled={busy} onClick={onStart} data-testid="bar-start">
            {tp('start')}
          </Button>
        ) : null}
        {act && working && s.missing.length === 0 ? (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={onDone}
            data-testid="bar-complete"
          >
            {tp('markDone')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
