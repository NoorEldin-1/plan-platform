import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Card } from '@plan/ui';
import {
  RunStatusBadge,
  SanitizedErrorText,
  Stamp,
} from '../../../../../../components/automation/common';
import { ReplayButton } from '../../../../../../components/automation/replay-button';
import { triggerText } from '../../../../../../components/automation/runs-table';
import { actionName } from '../../../../../../components/automation/step-label';
import {
  LoadFailed,
  NoAccess,
  PageHead,
} from '../../../../../../components/organization/page-state';
import { isReplayable, type Step } from '../../../../../../lib/api/automation';
import { getAutomationApi } from '../../../../../../lib/api/automation.server';
import { getOrgApi } from '../../../../../../lib/api/org.server';
import { hasPermission } from '../../../../../../lib/permissions';
import { getSession } from '../../../../../../lib/session';
import { load } from '../../../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.run');
  return { title: t('title') };
}

/**
 * One run (task 4.2): the pinned definition version, the identity it ran as, its trigger, timestamps, retry count,
 * each step's outcome per attempt, and sanitized errors (codes and safe messages only; the engine never records
 * internals). Replay needs `automation.replay` and asks for confirmation.
 */
export default async function RunPage({
  params,
}: {
  params: Promise<{ id: string; runId: string }>;
}) {
  const [{ id, runId }, t, session] = await Promise.all([
    params,
    getTranslations('automation'),
    getSession(),
  ]);
  if (!hasPermission(session.permissions, ['automation.read', 'automation.manage']))
    return (
      <>
        <PageHead title={t('run.title')} sub="" />
        <NoAccess />
      </>
    );
  const [run, workflow] = await Promise.all([
    load(async () => (await getAutomationApi()).getRun(runId)),
    load(async () => (await getAutomationApi()).getWorkflow(id)),
  ]);
  if (run.kind === 'notFound' || (run.kind === 'ok' && run.data.workflowId !== id)) notFound();
  if (run.kind === 'noAccess')
    return (
      <>
        <PageHead title={t('run.title')} sub="" />
        <NoAccess />
      </>
    );
  if (run.kind !== 'ok')
    return (
      <>
        <PageHead title={t('run.title')} sub="" />
        <LoadFailed />
      </>
    );
  const r = run.data;
  // The identity's name when the viewer may list members; otherwise its short id.
  const members = await load(async () => (await getOrgApi()).listMembers({ limit: 100 }));
  const actor =
    members.kind === 'ok'
      ? members.data.items.find((m) => m.id === r.runAsMembershipId)
      : undefined;
  const attempts = new Map<number, Step[]>();
  for (const s of r.steps) attempts.set(s.attempt, [...(attempts.get(s.attempt) ?? []), s]);
  const canReplay = hasPermission(session.permissions, 'automation.replay') && isReplayable(r);
  const workflowName = workflow.kind === 'ok' ? workflow.data.name : id.slice(0, 8);

  return (
    <>
      <nav className="crumbs" aria-label={t('breadcrumb')}>
        <Link href="/automation">{t('title')}</Link>
        <span aria-hidden="true"> / </span>
        <Link href={`/automation/${id}`}>{workflowName}</Link>
        <span aria-hidden="true"> / </span>
        <Link href={`/automation/${id}/runs`}>{t('runs.title')}</Link>
      </nav>
      <PageHead
        title={t('run.title')}
        sub={t('run.sub')}
        actions={canReplay ? <ReplayButton runId={r.id} workflowId={id} /> : undefined}
      />
      <div className="au-run">
        <Card title={t('run.summary')}>
          <dl className="au-facts" data-testid="run-facts">
            <dt>{t('runs.status')}</dt>
            <dd>
              <RunStatusBadge status={r.status} />
            </dd>
            <dt>{t('run.definitionVersion')}</dt>
            <dd className="mono" data-testid="run-version">
              {r.definitionVersion !== null ? `v${r.definitionVersion}` : '—'}
            </dd>
            <dt>{t('run.actor')}</dt>
            <dd data-testid="run-actor">
              {actor ? actor.displayName || actor.email : r.runAsMembershipId.slice(0, 8)}
            </dd>
            <dt>{t('runs.trigger')}</dt>
            <dd data-testid="run-trigger">
              {triggerText(t, r, (k) => t.has(k))}
              {r.trigger.resourceId ? (
                <span className="mono muted"> {r.trigger.resourceId}</span>
              ) : null}
            </dd>
            <dt>{t('run.created')}</dt>
            <dd>
              <Stamp value={r.createdAt} />
            </dd>
            <dt>{t('run.startedAt')}</dt>
            <dd>
              <Stamp value={r.startedAt} />
            </dd>
            <dt>{t('run.finishedAt')}</dt>
            <dd>
              <Stamp value={r.finishedAt} />
            </dd>
            <dt>{t('runs.retries')}</dt>
            <dd data-testid="run-retry-count">
              {t('run.retryCount', { n: r.retryCount, max: Math.max(0, r.maxAttempts - 1) })}
            </dd>
            {r.nextAttemptAt ? (
              <>
                <dt>{t('run.nextAttempt')}</dt>
                <dd>
                  <Stamp value={r.nextAttemptAt} />
                </dd>
              </>
            ) : null}
            {r.replayOfRunId ? (
              <>
                <dt>{t('run.replayOf')}</dt>
                <dd>
                  <Link href={`/automation/${id}/runs/${r.replayOfRunId}`} data-testid="replay-of">
                    {r.replayOfRunId.slice(0, 8)}
                  </Link>
                </dd>
              </>
            ) : null}
            <dt>{t('run.correlation')}</dt>
            <dd className="mono">{r.correlationId}</dd>
            {r.error ? (
              <>
                <dt>{t('runs.error')}</dt>
                <dd data-testid="run-error">
                  <SanitizedErrorText error={r.error} />
                </dd>
              </>
            ) : null}
          </dl>
          {r.trigger.type === 'intake_capped' ? (
            <p className="muted" data-testid="intake-capped-note">
              {t('run.intakeCapped')}
            </p>
          ) : null}
        </Card>
        <Card title={t('run.timeline')} sub={t('run.timelineSub')}>
          {r.steps.length === 0 ? (
            <p className="muted">{t('run.noSteps')}</p>
          ) : (
            [...attempts.entries()].map(([attempt, steps]) => (
              <section key={attempt} className="au-attempt" data-testid="attempt">
                <h3 className="h3">{t('run.attempt', { n: attempt })}</h3>
                <ol className="au-timeline">
                  {steps.map((s) => (
                    <li
                      key={`${attempt}-${s.stepIndex}`}
                      className="au-tl-step"
                      data-testid="run-step"
                      data-status={s.status}
                    >
                      <div className="au-tl-head">
                        <span className="au-tl-n">{s.stepIndex + 1}</span>
                        <strong>{actionName(t, s.actionKey)}</strong>
                        <RunStatusBadge status={s.status} />
                      </div>
                      <div className="au-tl-meta muted">
                        <Stamp value={s.startedAt} />
                        {s.finishedAt ? (
                          <>
                            {' → '}
                            <Stamp value={s.finishedAt} />
                          </>
                        ) : null}
                      </div>
                      <SanitizedErrorText error={s.error} />
                    </li>
                  ))}
                </ol>
              </section>
            ))
          )}
        </Card>
      </div>
    </>
  );
}
