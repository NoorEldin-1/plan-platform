/**
 * Links from tool results to the Plane page of the record (`url`), so Claude can say "open it here". Central and keyed
 * by tool name (the shared registry stays untouched): a rule names the record kind a tool returns and how to build
 * its web path (routes under `apps/web/src/app/(shell)`). Applied to the result object itself, to a list result, and
 * to the items of a page (`{ items: [...] }`). Records without an id the rule needs are left alone.
 */

type Rec = Record<string, unknown>;
type Args = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown): string | undefined =>
  typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : undefined;

interface LinkRule {
  tools: RegExp;
  path(rec: Rec, args: Args): string | undefined;
}

const byId =
  (prefix: string) =>
  (rec: Rec): string | undefined => {
    const id = uuid(rec.id);
    return id && `${prefix}/${id}`;
  };
const projectTab =
  (tab: string) =>
  (rec: Rec, args: Args): string | undefined => {
    const p = uuid(rec.projectId) ?? uuid(args.projectId) ?? uuid(args.id);
    return p && `/projects/${p}/${tab}`;
  };

/** A post of the content plan opens as a panel over the month it is planned in. */
const planPost = (rec: Rec): string | undefined => {
  const id = uuid(rec.id);
  const month = typeof rec.plannedDate === 'string' && /^\d{4}-\d{2}/.exec(rec.plannedDate)?.[0];
  return id && month ? `/studio/plan?month=${month}&post=${id}` : undefined;
};

export const LINK_RULES: readonly LinkRule[] = [
  {
    tools:
      /^(list_projects|list_my_projects|get_project|create_project|update_project|transition_project)$/,
    path: byId('/projects'),
  },
  {
    tools:
      /^(list_tasks|list_my_tasks|get_task|create_task|update_task|submit_task|transition_task|create_task_from_template)$/,
    path: byId('/tasks'),
  },
  {
    tools:
      /^(list_approval_requests|get_approval_request|request_approval|cancel_approval_request)$/,
    path: byId('/approvals/requests'),
  },
  {
    // Inbox rows are steps: link the request they belong to.
    tools: /^(list_my_approvals|decide_approval)$/,
    path: (rec) => {
      const id = uuid(rec.requestId);
      return id && `/approvals/requests/${id}`;
    },
  },
  {
    tools: /_change_requests?$/,
    path: projectTab('risks'),
  },
  {
    tools: /(_procedure_stage|^get_project_procedure(_progress)?)$/,
    path: (rec, args) => {
      const p = uuid(args.id) ?? uuid(rec.projectId);
      return p && `/projects/${p}/procedure`;
    },
  },
  { tools: /_knowledge_pages?$/, path: byId('/knowledge') },
  { tools: /_goals?$/, path: byId('/goals') },
  {
    // Before the posts of the publishing studio, whose names end the same way.
    tools:
      /^((list|create|get|update|restore)_content_plan_posts?|convert_content_plan_idea|take_content_plan_post_back)$/,
    path: planPost,
  },
  {
    tools: /^(list|create|update)_content_plan_ideas?$/,
    path: (rec) => (uuid(rec.id) ? '/studio/plan/ideas' : undefined),
  },
  // A deleted post or idea has no page to open.
  { tools: /^archive_content_plan_(post|idea)$/, path: () => undefined },
  { tools: /_(content|content_posts?|posts?)$/, path: byId('/studio/content') },
  { tools: /_brands?$/, path: byId('/studio/brands') },
  { tools: /_campaigns?$/, path: byId('/studio/campaigns') },
];

const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** Adds `url` to the record(s) of a tool result when a rule covers the tool. Never throws; returns a new value. */
export function withLinks(tool: string, data: unknown, args: Args, origin: string): unknown {
  const rule = LINK_RULES.find((r) => r.tools.test(tool));
  if (!rule) return data;
  const one = (v: unknown): unknown => {
    if (!isRec(v) || typeof v.url === 'string') return v;
    const path = rule.path(v, args);
    return path ? { ...v, url: `${origin}${path}` } : v;
  };
  if (Array.isArray(data)) return data.map(one);
  if (!isRec(data)) return data;
  if (Array.isArray(data.items)) return { ...(one(data) as Rec), items: data.items.map(one) };
  return one(data);
}
