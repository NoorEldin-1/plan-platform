import type { ToolDef } from './tool.types.js';
import { CORE_TOOLS } from './tools/core.tools.js';
import { PROJECTS_TOOLS } from './tools/projects.tools.js';
import { TASKS_TOOLS } from './tools/tasks.tools.js';
import { ACTIVITY_TOOLS } from './tools/activity.tools.js';
import { APPROVALS_TOOLS } from './tools/approvals.tools.js';
import { BLOCKERS_TOOLS } from './tools/blockers.tools.js';
import { BUDGETS_TOOLS } from './tools/budgets.tools.js';
import { CHANGE_REQUESTS_TOOLS } from './tools/change-requests.tools.js';
import { COMMENTS_TOOLS } from './tools/comments.tools.js';
import { DAILY_REPORTS_TOOLS } from './tools/daily-reports.tools.js';
import { FILES_TOOLS } from './tools/files.tools.js';
import { MY_WORK_TOOLS } from './tools/my-work.tools.js';
import { PROCEDURES_TOOLS } from './tools/procedures.tools.js';
import { RISKS_TOOLS } from './tools/risks.tools.js';
import { SPRINTS_TOOLS } from './tools/sprints.tools.js';
import { TASK_TEMPLATES_TOOLS } from './tools/task-templates.tools.js';
import { TIME_TOOLS } from './tools/time.tools.js';
import { TIMESHEETS_TOOLS } from './tools/timesheets.tools.js';

/** Every tool, in a stable order. Names are unique (checked at load). */
export const TOOL_REGISTRY: readonly ToolDef[] = Object.freeze([
  ...CORE_TOOLS,
  ...TASKS_TOOLS,
  ...PROJECTS_TOOLS,
  ...ACTIVITY_TOOLS,
  ...APPROVALS_TOOLS,
  ...BLOCKERS_TOOLS,
  ...BUDGETS_TOOLS,
  ...CHANGE_REQUESTS_TOOLS,
  ...COMMENTS_TOOLS,
  ...DAILY_REPORTS_TOOLS,
  ...FILES_TOOLS,
  ...MY_WORK_TOOLS,
  ...PROCEDURES_TOOLS,
  ...RISKS_TOOLS,
  ...SPRINTS_TOOLS,
  ...TASK_TEMPLATES_TOOLS,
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
