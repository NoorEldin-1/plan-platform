import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, toRoleDefinition, type Permission } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { conflict, staleVersion, unprocessable } from '../organizations/errors.js';
import { projectResource } from '../projects/index.js';
import { DAILY_REPORT_WINDOW_DAYS, TEAM_REPORT_MAX_PEOPLE } from './daily-reports.schemas.js';
import { orgDay, shiftDay, withinWindow } from './daily-reports.dates.js';
import type {
  DailyReportDto,
  DayQuery,
  MyDailyReportDto,
  SaveReportBody,
  TeamReportRowDto,
  TeamReportsDto,
} from './daily-reports.schemas.js';

export const DAILY_REPORT_ERROR = {
  SUBMITTED: 'DAILY_REPORT_ALREADY_SUBMITTED',
  CLOSED_DAY: 'DAILY_REPORT_DAY_CLOSED',
  EMPTY: 'DAILY_REPORT_EMPTY',
} as const;

type Row = Prisma.DailyReportGetPayload<object>;
const day = (d: Date): string => d.toISOString().slice(0, 10);
const asDate = (s: string): Date => new Date(`${s}T00:00:00Z`);

export const toDto = (r: Row): DailyReportDto => ({
  id: r.id,
  date: day(r.reportDate),
  accomplished: r.accomplished,
  planNext: r.planNext,
  minutesLogged: r.minutesLogged,
  hasBlocker: r.hasBlocker,
  status: r.status === 'submitted' ? 'submitted' : 'draft',
  submittedAt: r.submittedAt?.toISOString() ?? null,
  version: r.version,
  updatedAt: r.updatedAt.toISOString(),
});

/**
 * Daily reports. Writing is always about the CALLER's own report (the membership comes from the token, never from
 * the request), so there is no way to write somebody else's. A draft is private to its author; managers only ever
 * see submitted reports of the people their `daily_report.read` grants cover (decided with the same permission
 * engine and the same scope chain as every other read: organization, department, workspace or project).
 */
@Injectable()
export class DailyReportsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private async today(tx: Tx, actor: Actor, now = new Date()): Promise<string> {
    const org = await tx.organization.findFirst({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    return orgDay(now, org?.timeZone ?? 'UTC');
  }

  async mine(actor: Actor, query: DayQuery): Promise<MyDailyReportDto> {
    return this.run(actor, async (tx) => {
      const today = await this.today(tx, actor);
      const date = query.date ?? today;
      const span = DAILY_REPORT_WINDOW_DAYS + 4;
      const rows = await tx.dailyReport.findMany({
        where: {
          organizationId: actor.organizationId,
          membershipId: actor.membershipId,
          reportDate: { gte: asDate(shiftDay(today, -(span - 1))), lte: asDate(today) },
        },
        orderBy: { reportDate: 'desc' },
      });
      const byDay = new Map(rows.map((r) => [day(r.reportDate), r]));
      const current =
        byDay.get(date) ??
        (await tx.dailyReport.findFirst({
          where: {
            organizationId: actor.organizationId,
            membershipId: actor.membershipId,
            reportDate: asDate(date),
          },
        }));
      const recent: MyDailyReportDto['recent'] = [];
      for (let i = 0; i < span; i++) {
        const d = shiftDay(today, -i);
        const r = byDay.get(d);
        recent.push({
          date: d,
          status: r ? (r.status === 'submitted' ? 'submitted' : 'draft') : 'missing',
        });
      }
      return {
        today,
        date,
        report: current ? toDto(current) : null,
        editable: withinWindow(date, today, DAILY_REPORT_WINDOW_DAYS),
        recent,
      };
    });
  }

  async save(actor: Actor, body: SaveReportBody): Promise<MyDailyReportDto> {
    const saved = await this.run(actor, async (tx) => {
      const today = await this.today(tx, actor);
      const date = body.date ?? today;
      if (!withinWindow(date, today, DAILY_REPORT_WINDOW_DAYS))
        throw unprocessable(DAILY_REPORT_ERROR.CLOSED_DAY, 'That day is closed for reports', {
          date,
          today,
        });
      if (body.submit && body.accomplished.trim() === '')
        throw unprocessable(DAILY_REPORT_ERROR.EMPTY, 'Say what you worked on before submitting', {
          fields: { accomplished: ['required'] },
        });

      // Lock the person's row for that day (or create it) so two tabs cannot interleave.
      const existing = await tx.dailyReport.findFirst({
        where: {
          organizationId: actor.organizationId,
          membershipId: actor.membershipId,
          reportDate: asDate(date),
        },
      });
      if (existing) {
        if (body.expectedVersion !== undefined && body.expectedVersion !== existing.version)
          throw staleVersion('Daily report');
        if (existing.status === 'submitted' && !body.submit)
          throw conflict(
            DAILY_REPORT_ERROR.SUBMITTED,
            'A submitted report cannot go back to a draft; submit your correction instead',
          );
      }
      const data = {
        accomplished: body.accomplished,
        planNext: body.planNext ?? null,
        minutesLogged: body.minutesLogged ?? null,
        hasBlocker: body.hasBlocker,
      };
      const submittedAt = body.submit ? (existing?.submittedAt ?? new Date()) : null;
      let row: Row;
      try {
        row = existing
          ? await tx.dailyReport.update({
              where: { id: existing.id },
              data: {
                ...data,
                status: body.submit ? 'submitted' : 'draft',
                submittedAt,
              },
            })
          : await tx.dailyReport.create({
              data: {
                organizationId: actor.organizationId,
                membershipId: actor.membershipId,
                reportDate: asDate(date),
                ...data,
                status: body.submit ? 'submitted' : 'draft',
                submittedAt,
              },
            });
      } catch (e) {
        // A second tab created the day first: the caller reloads and edits that one.
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
          throw staleVersion('Daily report');
        throw e;
      }
      if (body.submit) {
        await recordChange(tx, actor, {
          operation:
            existing?.status === 'submitted' ? 'daily_report.corrected' : 'daily_report.submitted',
          resourceType: 'daily_report',
          resourceId: row.id,
          summary: { date, hasBlocker: row.hasBlocker, minutesLogged: row.minutesLogged },
          eventType: 'daily_report.submitted',
          payload: { dailyReportId: row.id, membershipId: actor.membershipId, date },
        });
      }
      return date;
    });
    return this.mine(actor, { date: saved });
  }

  /**
   * Who the caller may read reports of: every active, report-writing member whose department OR project the caller's
   * `daily_report.read` grants cover. The caller is never in their own team list.
   */
  async team(actor: Actor, query: DayQuery): Promise<TeamReportsDto> {
    const permission: Permission = 'daily_report.read';
    return this.run(actor, async (tx) => {
      const today = await this.today(tx, actor);
      const date = query.date ?? today;
      if (date > today)
        throw unprocessable(DAILY_REPORT_ERROR.CLOSED_DAY, 'That day has not happened yet', {
          date,
          today,
        });

      // Everyone expected to write a report: an active member holding `daily_report.submit` through a live grant.
      // A system role takes its permissions from the catalog in code (its stored rows may predate the key), a custom
      // role from its rows: the same rule the permission engine applies.
      const members = await tx.membership.findMany({
        where: {
          organizationId: actor.organizationId,
          status: 'active',
          id: { not: actor.membershipId },
          grants: { some: { revokedAt: null } },
        },
        select: {
          id: true,
          departmentId: true,
          user: { select: { displayName: true } },
          projectMemberships: { select: { projectId: true } },
          grants: {
            where: { revokedAt: null },
            select: {
              role: {
                select: {
                  key: true,
                  name: true,
                  isSystem: true,
                  permissions: { select: { permission: { select: { key: true } } } },
                },
              },
            },
          },
        },
        orderBy: { id: 'asc' },
      });
      const writers = members.filter((m) =>
        m.grants.some((g) => toRoleDefinition(g.role).permissions.includes('daily_report.submit')),
      );

      const projectIds = [
        ...new Set(writers.flatMap((w) => w.projectMemberships.map((p) => p.projectId))),
      ];
      const projects = projectIds.length
        ? await tx.project.findMany({
            where: { organizationId: actor.organizationId, id: { in: projectIds } },
            select: {
              id: true,
              organizationId: true,
              workspaceId: true,
              departmentId: true,
              ownerMembershipId: true,
              visibility: true,
              deletedAt: true,
            },
          })
        : [];
      const covered = new Set(
        projects
          .filter((p) => can(actor.principal, permission, projectResource(p)))
          .map((p) => p.id),
      );

      const visible = writers.filter((w) => {
        const inDepartment = can(actor.principal, permission, {
          organizationId: actor.organizationId,
          scopes: w.departmentId ? [{ type: 'department', id: w.departmentId }] : [],
        });
        return inDepartment || w.projectMemberships.some((p) => covered.has(p.projectId));
      });
      const listed = visible
        .sort(
          (a, b) =>
            a.user.displayName.localeCompare(b.user.displayName) || a.id.localeCompare(b.id),
        )
        .slice(0, TEAM_REPORT_MAX_PEOPLE);
      const rows = await tx.dailyReport.findMany({
        where: {
          organizationId: actor.organizationId,
          reportDate: asDate(date),
          membershipId: { in: listed.map((w) => w.id) },
        },
      });
      const byPerson = new Map(rows.map((r) => [r.membershipId, r]));
      const items: TeamReportRowDto[] = listed.map((w) => {
        const r = byPerson.get(w.id);
        const submitted = r?.status === 'submitted';
        return {
          membershipId: w.id,
          displayName: w.user.displayName,
          status: submitted ? 'submitted' : r ? 'draft' : 'missing',
          // A draft is private: only a submitted report leaves its author.
          report: submitted && r ? toDto(r) : null,
        };
      });
      return {
        today,
        date,
        items,
        submitted: items.filter((i) => i.status === 'submitted').length,
        total: items.length,
        truncated: visible.length > listed.length,
      };
    });
  }
}
