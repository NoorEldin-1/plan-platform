'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Avatar, Badge, Button, Card, Icon, Progress } from '@plan/ui';
import {
  setDeliverableStatusAction,
  setMilestoneStatusAction,
} from '../../app/(shell)/projects/actions';
import type { ProjectHealth } from '../../lib/api/project-health';
import type { ProjectDetail } from '../../lib/api/projects';
import { useFormat } from '../../lib/use-format';
import { transitionKey } from './labels';
import { HealthOverrideNote, ProjectHealthFact } from './project-health';
import { ProjectEditButton } from './project-edit';
import { ProjectTeamManager } from './project-team-manager';
import { StatusBadge } from './status-badge';
import { useProjectActions } from './use-project-actions';
import { useProjectTransition } from './use-project-transition';

export function ProjectOverview({
  project: p,
  departmentName,
  canViewBudget,
  canManageClientAccess = false,
  health = null,
  teamCandidates = null,
  departments = [],
}: {
  project: ProjectDetail;
  departmentName: string | null;
  /** The budget tab needs project.manage_budget or report.read; without either the link is not offered. */
  canViewBudget: boolean;
  /** client.manage_access: offers the client-portal sharing page. */
  canManageClientAccess?: boolean;
  /** Calculated health and its manual override; null when it could not be loaded. */
  health?: ProjectHealth | null;
  /** Active organization members, given only to people who may manage this project's team. */
  teamCandidates?: { id: string; displayName: string; email: string }[] | null;
  /** The organization's departments, for the "Edit details" dialog. */
  departments?: { id: string; name: string }[];
}) {
  const t = useTranslations('projects');
  const to = useTranslations('projects.overview');
  const tl = useTranslations('timeline');
  const tpn = useTranslations('planning.nav');
  const tca = useTranslations('clientAccess');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const { exec } = useProjectActions();
  const { run } = useProjectTransition();
  const name = (en: string, nameAr: string | null) => (ar && nameAr ? nameAr : en);
  const none = to('facts.none');
  const phaseName = (id: string | null) => {
    const ph = p.phases.find((x) => x.id === id);
    return ph ? name(ph.name, ph.nameAr) : null;
  };
  const canEdit = p.capabilities.update && !p.readOnly;
  const s = p.summary;
  const blocked = p.deliveryBlockers.reduce((n, b) => n + b.count, 0);

  return (
    <div data-testid="project-overview">
      <div className="mb">
        <Link href="/projects" className="pj-back">
          {to('back')}
        </Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{name(p.title, p.titleAr)}</h1>
          <p className="muted row gap-sm">
            <span className="pj-code" aria-label={to('code')}>
              {p.code}
            </span>
            <StatusBadge status={p.status} />
            {p.readOnly ? <Badge>{t('readOnlyBadge')}</Badge> : null}
          </p>
        </div>
        <div className="row wrap" role="group" aria-label={to('actions')}>
          <Link
            href={`/projects/${encodeURIComponent(p.id)}/timeline`}
            className="btn"
            data-testid="open-timeline"
          >
            <Icon name="gantt" size={16} />
            {tl('title')}
          </Link>
          {(canViewBudget
            ? (['sprints', 'backlog', 'risks', 'budget'] as const)
            : (['sprints', 'backlog', 'risks'] as const)
          ).map((tab) => (
            <Link
              key={tab}
              href={`/projects/${encodeURIComponent(p.id)}/${tab}`}
              className="btn"
              data-testid={`open-${tab}`}
            >
              {tpn(tab)}
            </Link>
          ))}
          {canManageClientAccess ? (
            <Link
              href={`/projects/${encodeURIComponent(p.id)}/client-access`}
              className="btn"
              data-testid="open-client-access"
            >
              {tca('title')}
            </Link>
          ) : null}
          {canEdit ? <ProjectEditButton project={p} departments={departments} /> : null}
          {p.transitions.map((next) => (
            <Button
              key={next}
              variant={next === 'archived' ? 'default' : 'dark'}
              data-testid={`transition-${next}`}
              onClick={() => void run(p, next)}
            >
              {t(`transition.${transitionKey(p.status, next)}`)}
            </Button>
          ))}
        </div>
      </div>

      {p.readOnly ? (
        <div className="pj-override pj-ro" role="status" data-testid="readonly-banner">
          <Icon name="lock" size={16} />
          <span>
            <b>{to('readOnlyTitle')}</b> {to('readOnlyText')}
          </span>
        </div>
      ) : null}

      <Card className="mb">
        <dl className="pj-facts">
          <div>
            <dt>{to('facts.owner')}</dt>
            <dd>
              <span className="row gap-sm">
                <Avatar name={p.owner.displayName} size="sm" decorative />
                {p.owner.displayName}
              </span>
            </dd>
          </div>
          {health ? (
            <div data-testid="health-fact">
              <dt>{to('facts.health')}</dt>
              <ProjectHealthFact health={health} projectId={p.id} />
            </div>
          ) : null}
          <div>
            <dt>{to('facts.department')}</dt>
            <dd>{departmentName ?? none}</dd>
          </div>
          <div>
            <dt>{to('facts.dates')}</dt>
            <dd>
              {t('wizard.review.dates', {
                start: f.dateLong(p.startDate),
                end: f.dateLong(p.targetDate),
              })}
            </dd>
          </div>
          <div>
            <dt>{to('facts.visibility')}</dt>
            <dd>{to(`visibility.${p.visibility}`)}</dd>
          </div>
          <div>
            <dt>{to('facts.budget')}</dt>
            <dd>{p.budget && p.currency ? f.money(Number(p.budget), p.currency) : none}</dd>
          </div>
          <div>
            <dt>{to('facts.client')}</dt>
            <dd>{p.clientReference ?? none}</dd>
          </div>
          <div>
            <dt>{to('facts.template')}</dt>
            <dd>{p.createdFromTemplate ?? none}</dd>
          </div>
        </dl>
        {health ? <HealthOverrideNote health={health} projectId={p.id} /> : null}
        {p.objective ? <p className="mt">{p.objective}</p> : null}
      </Card>

      <div className="grid g3 mb">
        <Card className="kpi" data-testid="kpi-progress">
          <span className="label">{to('kpi.progress')}</span>
          {p.progress.ratio === null ? (
            <>
              <span className="value">—</span>
              <span className="muted">{to('kpi.progressNone')}</span>
            </>
          ) : (
            <>
              <span className="value">{f.pct(p.progress.ratio)}</span>
              <Progress value={p.progress.ratio} label={to('kpi.progress')} />
            </>
          )}
        </Card>
        <Card className="kpi" data-testid="kpi-milestones">
          <span className="label">{to('kpi.milestones')}</span>
          <span className="value">
            {f.num(s.milestonesAchieved)}/{f.num(s.milestonesTotal)}
          </span>
          <span className="muted">
            {to('kpi.milestonesOf', {
              done: f.num(s.milestonesAchieved),
              total: f.num(s.milestonesTotal),
            })}
            {s.milestonesOverdue ? ` · ${to('kpi.overdue', { count: s.milestonesOverdue })}` : ''}
          </span>
        </Card>
        <Card className="kpi" data-testid="kpi-deliverables">
          <span className="label">{to('kpi.deliverables')}</span>
          <span className="value">
            {f.num(s.deliverablesRequiredDone)}/{f.num(s.deliverablesRequired)}
          </span>
          <span className="muted">
            {to('kpi.deliverablesOf', {
              done: f.num(s.deliverablesRequiredDone),
              total: f.num(s.deliverablesRequired),
            })}
          </span>
        </Card>
      </div>

      <div className="grid g2">
        <div className="col" style={{ gap: 16 }}>
          <Card>
            <h2 className="h3">{to('phases.title')}</h2>
            {p.phases.length === 0 ? (
              <p className="muted">{to('phases.empty')}</p>
            ) : (
              <ol className="pj-phases" data-testid="phase-list">
                {p.phases.map((ph) => (
                  <li className="pj-phase" key={ph.id}>
                    <b>{name(ph.name, ph.nameAr)}</b>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card>
            <h2 className="h3">{to('milestones.title')}</h2>
            {p.milestones.length === 0 ? (
              <p className="muted">{to('milestones.empty')}</p>
            ) : (
              <ul className="pj-checks" data-testid="milestone-list">
                {p.milestones.map((m) => {
                  const label = name(m.name, m.nameAr);
                  const done = m.status === 'achieved';
                  return (
                    <li key={m.id} data-testid="milestone-row">
                      <input
                        type="checkbox"
                        checked={done}
                        disabled={!canEdit}
                        aria-label={to(done ? 'milestones.markOpen' : 'milestones.markAchieved', {
                          name: label,
                        })}
                        onChange={() =>
                          void exec(
                            setMilestoneStatusAction(p.id, m.id, done ? 'open' : 'achieved'),
                          )
                        }
                      />
                      <span style={{ flex: 1 }}>
                        <span className={done ? 'pj-done' : undefined}>{label}</span>
                        <span className="muted pj-sub" style={{ display: 'block' }}>
                          {to('milestones.due', { date: f.dateLong(m.dueDate) })}
                          {phaseName(m.phaseId) ? ` · ${phaseName(m.phaseId)}` : ''}
                        </span>
                      </span>
                      {m.overdue ? <Badge tone="red">{to('milestones.late')}</Badge> : null}
                      {done ? <Badge tone="green">{to('milestones.achieved')}</Badge> : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {teamCandidates && p.capabilities.manageMembers && !p.readOnly ? (
              <ProjectTeamManager
                projectId={p.id}
                members={p.members}
                candidates={teamCandidates}
              />
            ) : null}
          </Card>
        </div>

        <div className="col" style={{ gap: 16 }}>
          <Card>
            <h2 className="h3">{to('deliverables.title')}</h2>
            {p.deliverables.length === 0 ? (
              <p className="muted">{to('deliverables.empty')}</p>
            ) : (
              <ul className="pj-checks" data-testid="deliverable-list">
                {p.deliverables.map((d) => {
                  const label = name(d.name, d.nameAr);
                  const done = d.status === 'done';
                  return (
                    <li key={d.id} data-testid="deliverable-row">
                      <input
                        type="checkbox"
                        checked={done}
                        disabled={!canEdit}
                        aria-label={to(
                          done ? 'deliverables.markPending' : 'deliverables.markDone',
                          { name: label },
                        )}
                        onChange={() =>
                          void exec(
                            setDeliverableStatusAction(p.id, d.id, done ? 'pending' : 'done'),
                          )
                        }
                      />
                      <span style={{ flex: 1 }} className={done ? 'pj-done' : undefined}>
                        {label}
                      </span>
                      <Badge tone={d.required ? 'amber' : 'gray'}>
                        {to(d.required ? 'deliverables.required' : 'deliverables.optional')}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="pj-tlnote" data-testid="delivery-gate">
              <b>{to('gate.title')}</b>{' '}
              {blocked ? to('gate.blocked', { count: blocked }) : to('gate.ready')}
            </div>
          </Card>

          <Card>
            <h2 className="h3">{to('team.title')}</h2>
            {p.members.length === 0 ? (
              <p className="muted">{to('team.empty')}</p>
            ) : (
              <ul className="pj-memrows" data-testid="member-list">
                {p.members.map((m) => (
                  <li className="pj-memrow" key={m.membershipId}>
                    <Avatar name={m.displayName} size="sm" decorative />
                    <span className="pj-memname">
                      <b>{m.displayName}</b>
                      <span className="muted">{m.email}</span>
                    </span>
                    <Badge>{to(`role.${m.isOwner ? 'owner' : m.role}`)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
