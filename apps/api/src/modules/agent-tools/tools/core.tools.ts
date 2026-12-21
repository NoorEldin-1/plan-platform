import { type PrismaClient } from '@plan/database';
import { effectivePermissions, orgResource } from '@plan/permissions';
import { createComment } from '@plan/validation';
import { MembershipService } from '../../../auth/membership.service.js';
import { DB } from '../../../database/database.module.js';
import { inboxQuery } from '../../approvals/approvals.schemas.js';
import { ApprovalsService } from '../../approvals/approvals.service.js';
import { CommentsService } from '../../comments/comments.service.js';
import { globalSearchQuery } from '../../global-search/global-search.schemas.js';
import { GlobalSearchService } from '../../global-search/global-search.service.js';
import { myTasksQuery } from '../../my-work/my-work.schemas.js';
import { MyWorkService } from '../../my-work/my-work.service.js';
import { manualEntryBody } from '../../time/time.schemas.js';
import { TimeService } from '../../time/time.service.js';
import { routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/**
 * Everyday tools: who am I, search, my tasks, my approvals, comment, log time. The assistant inlines these in every
 * request; the rest of the registry is reached through `find_tools`.
 */
type SearchResult = Awaited<ReturnType<GlobalSearchService['search']>>;

/** Record type of each search group, as written on every hit. */
const GROUP_TYPE = {
  projects: 'project',
  tasks: 'task',
  people: 'person',
  articles: 'knowledge_page',
} as const;

/**
 * Labels every `search` hit as the organization's own data (`source: "plan-data"` and its record type), so a model
 * never presents a knowledge page or a task as the PLAN user guide (MCP-1; the guide is `search_help`, `plan-guide`).
 */
export function labelPlanData(res: SearchResult) {
  const tag = <T extends object, K extends keyof typeof GROUP_TYPE>(hits: T[], k: K) =>
    hits.map((hit) => ({ source: 'plan-data' as const, type: GROUP_TYPE[k], ...hit }));
  return {
    source: 'plan-data' as const,
    q: res.q,
    groups: {
      projects: tag(res.groups.projects, 'projects'),
      tasks: tag(res.groups.tasks, 'tasks'),
      people: tag(res.groups.people, 'people'),
      articles: tag(res.groups.articles, 'articles'),
    },
  };
}

export const CORE_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'whoami',
    module: 'core',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /me',
    description:
      'Who the signed-in user is: user, organization, membership id (a uuid used as ownerMembershipId, assignee...), roles and organization-level permissions. Call it first when you need your own ids.',
    input: routeInput({}),
    run: async (actor) => {
      const [user, active] = await Promise.all([
        svc<PrismaClient>(DB).user.findUnique({
          where: { id: actor.userId },
          select: { id: true, email: true, displayName: true, locale: true },
        }),
        svc(MembershipService).loadActiveOrganization(actor.userId, actor.organizationId),
      ]);
      return {
        user,
        organization: {
          id: active.organizationId,
          name: active.organizationName,
          slug: active.organizationSlug,
        },
        membershipId: active.membershipId,
        roles: active.roles,
        permissions: effectivePermissions(active.principal, orgResource(active.organizationId)),
      };
    },
  }),
  tool({
    name: 'search',
    module: 'global-search',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    alsoAccepts: ['task.read', 'member.read', 'knowledge.read'],
    route: 'GET /search',
    description:
      'Search projects, tasks, people and knowledge pages by text (q), in Arabic or English: matching understands Arabic word forms (plurals, prefixes) and, when AI is on, meaning across languages. Every hit is labelled source "plan-data" with its type: it is the organization’s own content, NOT the PLAN user guide (for how PLAN works use search_help). It searches everything by default; only pass type when the user asked for one kind. Use it whenever the user names something and you need its uuid; never guess ids.',
    input: routeInput({}, globalSearchQuery),
    run: async (actor, args) => {
      const { rest } = splitArgs(args, [], globalSearchQuery);
      // One tool call is one deliberate search: hybrid unless the caller explicitly turned it off.
      const res = await svc(GlobalSearchService).search(actor, {
        ...rest,
        semantic: rest.semantic ?? '1',
      });
      return labelPlanData(res);
    },
  }),
  tool({
    name: 'list_my_tasks',
    module: 'my-work',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /me/tasks',
    description:
      'The tasks assigned to the signed-in user (open ones by default). Use it for "what do I have to do"; optional due-date window (YYYY-MM-DD).',
    input: routeInput({}, myTasksQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], myTasksQuery);
      return svc(MyWorkService).tasks(actor, rest);
    },
  }),
  tool({
    name: 'list_my_approvals',
    module: 'approvals',
    kind: 'read',
    sensitive: false,
    permission: 'approval.decide',
    route: 'GET /approvals/inbox',
    description:
      'The approval steps waiting for the signed-in user to decide (including delegated ones). Decide one with decide_approval.',
    input: routeInput({}, inboxQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], inboxQuery);
      return svc(ApprovalsService).inbox(actor, rest);
    },
  }),
  tool({
    name: 'add_comment',
    module: 'comments',
    kind: 'write',
    sensitive: false,
    permission: 'project.read',
    route: 'POST /comments',
    description:
      'Add a comment to a task or project: resourceType "task" or "project", resourceId (uuid), body text. Mention people with @Display Name.',
    input: routeInput({}, createComment),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createComment);
      return svc(CommentsService).create(actor, rest);
    },
  }),
  tool({
    name: 'log_time',
    module: 'time',
    kind: 'write',
    sensitive: false,
    permission: 'timesheet.log',
    route: 'POST /time/entries',
    description:
      'Log time worked on a task or project (taskId or projectId): either workDate (YYYY-MM-DD) + durationMinutes, or startedAt + endedAt (ISO date-time). Optional note.',
    input: routeInput({}, manualEntryBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], manualEntryBody);
      return svc(TimeService).createManual(actor, rest);
    },
  }),
];
