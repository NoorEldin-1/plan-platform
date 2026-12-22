import {
  effectivePermissions,
  orgResource,
  PERMISSION_DEFINITIONS,
  type Permission,
} from '@plan/permissions';
import { z } from 'zod';
import type { MembershipService } from '../../../auth/membership.service.js';
import type { ToolDef } from '../../agent-tools/index.js';
import type { Actor } from '../../organizations/actor.js';
import { HELP_TOPICS, helpTopic, renderTopic, searchHelp } from './guide-help.js';
import { matchPage, pathOf } from './screens.js';

/**
 * Help tools of the MCP server: they explain Plane itself (the user guide, a pasted screen link, the caller's own
 * permissions). They mirror no controller route, so they live here and NOT in the shared `TOOL_REGISTRY` (whose
 * coverage test pairs every tool with exactly one route); the MCP controller lists and runs them next to the
 * registry tools. Read only, no permission needed beyond being a member.
 */

const lang = z
  .enum(['en', 'ar'])
  .optional()
  .describe(
    'Language of the text: "en" or "ar". Default: the language of the query, else English.',
  );

export interface HelpDeps {
  /** Public origin of the web app, e.g. `https://plan.example.com`. */
  origin: string;
  memberships: MembershipService;
  /** Whether the caller can use a tool now (feature on, permission held): explain_page lists only those. */
  usable(actor: Actor): Promise<Set<string>>;
}

const help = <I extends z.ZodTypeAny>(
  def: Pick<ToolDef<I>, 'name' | 'description' | 'input' | 'run'>,
): ToolDef =>
  ({
    module: 'core',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: '',
    ...def,
  }) as unknown as ToolDef;

/** Source label of every help result: the Plane user guide (never organization data, see the `search` tool). */
export const GUIDE_SOURCE = 'plan-guide';

const arabic = (s: string): boolean => /\p{Script=Arabic}/u.test(s);

/** Plain-word names of the permission groups (the part before the dot). */
const GROUPS: Record<string, string> = {
  org: 'Organization',
  admin: 'Administration',
  integration: 'Integrations',
  workspace: 'Workspaces',
  department: 'Departments',
  team: 'Teams',
  member: 'People',
  role: 'Roles',
  audit: 'Audit log',
  project: 'Projects',
  task: 'Tasks',
  approval: 'Approvals',
  timesheet: 'Time and timesheets',
  report: 'Reports',
  content: 'Studio content',
  knowledge: 'Knowledge',
  goal: 'Goals',
  ai: 'AI',
};

export function helpTools(deps: HelpDeps): ToolDef[] {
  const link = (path: string): string => `${deps.origin}${path}`;
  return [
    help({
      name: 'search_help',
      description:
        'Search the Plane user guide (English and Arabic) for how something works: pages, roles, task statuses, procedures, approvals, time, Studio. Returns ranked topic ids with a snippet, each labelled source "plan-guide" with its guide section and /guide link; read one with get_help_topic. Only these help results are the guide: quote the guide from them, never from search (organization data).',
      input: z.object({
        query: z.string().min(1).max(200).describe('Words to look for, in English or Arabic.'),
        lang,
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe('Most results to return (default 8).'),
      }),
      run: async (_actor, args: { query: string; lang?: 'en' | 'ar'; limit?: number }) => ({
        source: GUIDE_SOURCE,
        results: searchHelp(args.query, args.lang, args.limit ?? 8).map((r) => {
          const sectionId = helpTopic(r.id)?.sectionId ?? r.id.split('/')[0]!;
          return {
            source: GUIDE_SOURCE,
            ...r,
            sectionId,
            guideUrl: link(`/guide#${sectionId}`),
          };
        }),
        guide: link('/guide'),
      }),
    }),
    help({
      name: 'get_help_topic',
      description:
        'The full text (markdown) of one user-guide topic from search_help: a section id like "tasks", a page like "page/projects", a role like "role/employee", or a block id like "tasks/2". Labelled source "plan-guide" (the Plane user guide) with its section and /guide link; includes the Plane link.',
      input: z.object({
        id: z.string().min(1).max(80).describe('Topic id returned by search_help.'),
        lang,
      }),
      run: async (_actor, args: { id: string; lang?: 'en' | 'ar' }) => {
        const t = helpTopic(args.id);
        const l = args.lang ?? 'en';
        if (!t)
          return {
            error: 'Unknown topic id',
            sections: [
              ...new Set(HELP_TOPICS.filter((x) => x.kind === 'section').map((x) => x.id)),
            ],
          };
        return {
          source: GUIDE_SOURCE,
          id: t.id,
          sectionId: t.sectionId,
          kind: t.kind,
          title: t.title[l],
          markdown: renderTopic(t.id, l),
          url: link(t.path),
          guideUrl: link(`/guide#${t.sectionId}`),
        };
      },
    }),
    help({
      name: 'explain_page',
      description:
        'Explain a Plane screen from a pasted link or path (e.g. https://<host>/projects/<id>/board or /tasks/<id>): what the screen is, what you can do there, and the tools that do the same.',
      input: z.object({
        url: z.string().min(1).max(2000).describe('A Plane URL or path.'),
        lang,
      }),
      run: async (actor, args: { url: string; lang?: 'en' | 'ar' }) => {
        const l = args.lang ?? (arabic(args.url) ? 'ar' : 'en');
        const m = matchPage(args.url);
        if (!m)
          return {
            path: pathOf(args.url),
            found: false,
            hint: 'Not a known Plane screen. Try search_help with what the user is looking at.',
          };
        const usable = await deps.usable(actor);
        return {
          path: pathOf(args.url),
          found: true,
          screen: m.name[l],
          pattern: m.path,
          what: m.what[l],
          ...(Object.keys(m.params).length ? { ids: m.params } : {}),
          tools: m.tools.filter((t) => usable.has(t)),
          helpTopic: m.topic,
          url: link(pathOf(args.url)),
        };
      },
    }),
    help({
      name: 'my_permissions',
      description:
        'What the signed-in user can and cannot do in this organization (organization-level permissions grouped by area, plus role names). Use it to explain why something is not allowed.',
      input: z.object({}),
      run: async (actor) => {
        const active = await deps.memberships.loadActiveOrganization(
          actor.userId,
          actor.organizationId,
        );
        const held = new Set(
          effectivePermissions(actor.principal, orgResource(actor.organizationId)),
        );
        return {
          roles: active.roles.map((r) => r.name),
          ...permissionGroups(held),
          note: 'Organization-level view: a project or department role can add permissions inside that project or department only.',
        };
      },
    }),
  ];
}

/** Staff permissions split into what the caller holds and what they do not, grouped by area, in plain words. */
export function permissionGroups(held: ReadonlySet<string>): {
  can: Record<string, string[]>;
  cannot: Record<string, string[]>;
} {
  const can: Record<string, string[]> = {};
  const cannot: Record<string, string[]> = {};
  for (const [key, d] of Object.entries(PERMISSION_DEFINITIONS) as [
    Permission,
    { description: string; audience: string },
  ][]) {
    if (d.audience === 'client') continue;
    const prefix = key.split('.')[0]!;
    const group = GROUPS[prefix] ?? prefix.charAt(0).toUpperCase() + prefix.slice(1);
    const bucket = held.has(key) ? can : cannot;
    (bucket[group] ??= []).push(d.description);
  }
  return { can, cannot };
}
