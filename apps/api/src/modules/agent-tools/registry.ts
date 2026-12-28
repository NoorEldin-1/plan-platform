import type { ToolDef } from './tool.types.js';
import { CORE_TOOLS } from './tools/core.tools.js';
import { PROJECTS_TOOLS } from './tools/projects.tools.js';
import { TASKS_TOOLS } from './tools/tasks.tools.js';
import { ACTIVITY_TOOLS } from './tools/activity.tools.js';
import { AI_GATEWAY_TOOLS } from './tools/ai-gateway.tools.js';
import { AI_TOOLS } from './tools/ai.tools.js';
import { APPROVALS_TOOLS } from './tools/approvals.tools.js';
import { AUDIT_TOOLS } from './tools/audit.tools.js';
import { AUTOMATION_TOOLS } from './tools/automation.tools.js';
import { BLOCKERS_TOOLS } from './tools/blockers.tools.js';
import { BRANDS_TOOLS } from './tools/brands.tools.js';
import { BUDGETS_TOOLS } from './tools/budgets.tools.js';
import { CAMPAIGNS_TOOLS } from './tools/campaigns.tools.js';
import { CAPACITY_TOOLS } from './tools/capacity.tools.js';
import { CHANGE_REQUESTS_TOOLS } from './tools/change-requests.tools.js';
import { CHAT_TOOLS } from './tools/chat.tools.js';
import { COMMENTS_TOOLS } from './tools/comments.tools.js';
import { CONTENT_TOOLS } from './tools/content.tools.js';
import { CONTENT_PLAN_TOOLS } from './tools/content-plan.tools.js';
import { DAILY_REPORTS_TOOLS } from './tools/daily-reports.tools.js';
import { DASHBOARDS_TOOLS } from './tools/dashboards.tools.js';
import { DEPARTMENTS_TOOLS } from './tools/departments.tools.js';
import { FILES_TOOLS } from './tools/files.tools.js';
import { GOALS_TOOLS } from './tools/goals.tools.js';
import { INVITATIONS_TOOLS } from './tools/invitations.tools.js';
import { KNOWLEDGE_TOOLS } from './tools/knowledge.tools.js';
import { LEGAL_HOLDS_TOOLS } from './tools/legal-holds.tools.js';
import { MEMBERS_TOOLS } from './tools/members.tools.js';
import { MY_WORK_TOOLS } from './tools/my-work.tools.js';
import { NOTIFICATIONS_TOOLS } from './tools/notifications.tools.js';
import { ORGANIZATIONS_TOOLS } from './tools/organizations.tools.js';
import { PORTAL_TOOLS } from './tools/portal.tools.js';
import { PROCEDURES_TOOLS } from './tools/procedures.tools.js';
import { PROJECT_HEALTH_TOOLS } from './tools/project-health.tools.js';
import { PUBLISHING_TOOLS } from './tools/publishing.tools.js';
import { REPORTS_TOOLS } from './tools/reports.tools.js';
import { RISKS_TOOLS } from './tools/risks.tools.js';
import { ROLES_TOOLS } from './tools/roles.tools.js';
import { SAVED_VIEWS_TOOLS } from './tools/saved-views.tools.js';
import { SOCIAL_ACCOUNTS_TOOLS } from './tools/social-accounts.tools.js';
import { SPRINTS_TOOLS } from './tools/sprints.tools.js';
import { SUPPORT_ACCESS_TOOLS } from './tools/support-access.tools.js';
import { TASK_TEMPLATES_TOOLS } from './tools/task-templates.tools.js';
import { TEAMS_TOOLS } from './tools/teams.tools.js';
import { TENANT_SETTINGS_TOOLS } from './tools/tenant-settings.tools.js';
import { TIME_TOOLS } from './tools/time.tools.js';
import { TIMESHEETS_TOOLS } from './tools/timesheets.tools.js';

/** Every tool, in a stable order. Names are unique (checked at load). */
export const TOOL_REGISTRY: readonly ToolDef[] = Object.freeze([
  ...CORE_TOOLS,
  ...TASKS_TOOLS,
  ...PROJECTS_TOOLS,
  ...ACTIVITY_TOOLS,
  ...AI_GATEWAY_TOOLS,
  ...AI_TOOLS,
  ...APPROVALS_TOOLS,
  ...AUDIT_TOOLS,
  ...AUTOMATION_TOOLS,
  ...BLOCKERS_TOOLS,
  ...BRANDS_TOOLS,
  ...BUDGETS_TOOLS,
  ...CAMPAIGNS_TOOLS,
  ...CAPACITY_TOOLS,
  ...CHANGE_REQUESTS_TOOLS,
  ...COMMENTS_TOOLS,
  ...CHAT_TOOLS,
  ...CONTENT_TOOLS,
  ...CONTENT_PLAN_TOOLS,
  ...DAILY_REPORTS_TOOLS,
  ...DASHBOARDS_TOOLS,
  ...DEPARTMENTS_TOOLS,
  ...FILES_TOOLS,
  ...GOALS_TOOLS,
  ...INVITATIONS_TOOLS,
  ...KNOWLEDGE_TOOLS,
  ...LEGAL_HOLDS_TOOLS,
  ...MEMBERS_TOOLS,
  ...MY_WORK_TOOLS,
  ...NOTIFICATIONS_TOOLS,
  ...ORGANIZATIONS_TOOLS,
  ...PORTAL_TOOLS,
  ...PROCEDURES_TOOLS,
  ...PROJECT_HEALTH_TOOLS,
  ...PUBLISHING_TOOLS,
  ...REPORTS_TOOLS,
  ...RISKS_TOOLS,
  ...ROLES_TOOLS,
  ...SAVED_VIEWS_TOOLS,
  ...SOCIAL_ACCOUNTS_TOOLS,
  ...SPRINTS_TOOLS,
  ...SUPPORT_ACCESS_TOOLS,
  ...TASK_TEMPLATES_TOOLS,
  ...TEAMS_TOOLS,
  ...TENANT_SETTINGS_TOOLS,
  ...TIME_TOOLS,
  ...TIMESHEETS_TOOLS,
]);

const seen = new Set<string>();
for (const t of TOOL_REGISTRY) {
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(t.name))
    throw new Error(`agent-tools: bad tool name ${t.name}`);
  if (seen.has(t.name)) throw new Error(`agent-tools: duplicate tool ${t.name}`);
  seen.add(t.name);
}

export function findTool(name: string): ToolDef | undefined {
  return TOOL_REGISTRY.find((t) => t.name === name);
}

/** `POST /projects/:projectId/tasks` -> `{ method: 'post', path: 'projects/:projectId/tasks' }`. */
export function parseRoute(route: string): { method: string; path: string } {
  const [method = '', path = ''] = route.trim().split(/\s+/);
  return { method: method.toLowerCase(), path: path.replace(/^\/+|\/+$/g, '') };
}
