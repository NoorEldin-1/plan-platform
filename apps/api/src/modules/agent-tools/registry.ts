import type { ToolDef } from './tool.types.js';
import { CORE_TOOLS } from './tools/core.tools.js';
import { PROJECTS_TOOLS } from './tools/projects.tools.js';
import { TASKS_TOOLS } from './tools/tasks.tools.js';

/** Every tool, in a stable order. Names are unique (checked at load). */
export const TOOL_REGISTRY: readonly ToolDef[] = Object.freeze([
  ...CORE_TOOLS,
  ...TASKS_TOOLS,
  ...PROJECTS_TOOLS,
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
