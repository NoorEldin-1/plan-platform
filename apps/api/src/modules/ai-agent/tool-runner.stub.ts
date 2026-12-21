import { HttpException, Injectable } from '@nestjs/common';
import type { Permission } from '@plan/permissions';
import { createTask, projectListQuery } from '@plan/validation';
import { z } from 'zod';
import type { Actor } from '../organizations/actor.js';
import { holdsAnywhere } from '../organizations/authz.js';
import { ProjectsService } from '../projects/index.js';
import { TasksService } from '../tasks/index.js';
import type {
  ToolContext,
  ToolDef,
  ToolErrorCode,
  ToolRunResult,
  ToolRunnerLike,
} from './tool-runner.port.js';

// TEMPORARY stand-in for the shared ToolRunner (plan Task M1) with four core tools, so the assistant can be built and
// tested before the registry lands. Deleted when the assistant is rebased onto `agent-tools`.

const uuid = z.guid().transform((s) => s.toLowerCase());
const MAX_RESULT = 64 * 1024;

function codeOf(error: unknown): ToolErrorCode | null {
  if (!(error instanceof HttpException)) return null;
  const s = error.getStatus();
  const body = error.getResponse() as { code?: string };
  if (body?.code === 'FEATURE_DISABLED') return 'FEATURE_DISABLED';
  if (s === 403) return 'FORBIDDEN';
  if (s === 404) return 'NOT_FOUND';
  if (s === 409) return 'CONFLICT';
  if (s === 429) return 'RATE_LIMITED';
  if (s === 400 || s === 422) return 'VALIDATION';
  return null;
}

@Injectable()
export class StubToolRunner implements ToolRunnerLike {
  private readonly defs: ToolDef[];

  constructor(tasks: TasksService, projects: ProjectsService) {
    const def = <I extends z.ZodTypeAny>(d: ToolDef<I>): ToolDef => d as unknown as ToolDef;
    this.defs = [
      def({
        name: 'whoami',
        module: 'core',
        kind: 'read',
        sensitive: false,
        permission: null,
        route: 'GET /me',
        description: 'Who the current user is in this organization (user, membership).',
        input: z.strictObject({}),
        run: async (actor) => ({ userId: actor.userId, membershipId: actor.membershipId }),
      }),
      def({
        name: 'list_projects',
        module: 'projects',
        kind: 'read',
        sensitive: false,
        permission: 'project.read',
        route: 'GET /projects',
        description: 'List the projects the user can see (id, code, title, status).',
        input: projectListQuery,
        run: (actor, args) => projects.list(actor, args),
      }),
      def({
        name: 'get_task',
        module: 'tasks',
        kind: 'read',
        sensitive: false,
        permission: 'task.read',
        route: 'GET /tasks/:id',
        description: 'Read one task by id.',
        input: z.strictObject({ id: uuid }),
        run: (actor, args) => tasks.get(actor, args.id),
      }),
      def({
        name: 'create_task',
        module: 'tasks',
        kind: 'write',
        sensitive: false,
        permission: 'task.create',
        route: 'POST /projects/:projectId/tasks',
        description: 'Create a task in a project.',
        input: createTask.extend({ projectId: uuid }),
        run: (actor, args) => {
          const { projectId, ...body } = args as { projectId: string } & Record<string, unknown>;
          return tasks.create(actor, projectId, body as never);
        },
      }),
    ];
  }

  async list(actor: Actor): Promise<ToolDef[]> {
    return this.defs.filter(
      (d) => d.permission === null || holdsAnywhere(actor.principal, d.permission as Permission),
    );
  }

  async run(
    actor: Actor,
    name: string,
    rawArgs: unknown,
    ctx: ToolContext,
  ): Promise<ToolRunResult> {
    void ctx;
    const d = this.defs.find((x) => x.name === name);
    if (!d) return { ok: false, code: 'NOT_FOUND', message: `Unknown tool ${name}` };
    const parsed = d.input.safeParse(rawArgs ?? {});
    if (!parsed.success) return { ok: false, code: 'VALIDATION', message: parsed.error.message };
    if (d.permission && !holdsAnywhere(actor.principal, d.permission as Permission)) {
      return { ok: false, code: 'FORBIDDEN', message: 'Access denied' };
    }
    try {
      const data = await d.run(actor, parsed.data, ctx);
      const text = JSON.stringify(data ?? null);
      return text.length > MAX_RESULT
        ? {
            ok: true,
            data: JSON.parse(JSON.stringify({ partial: text.slice(0, MAX_RESULT) })),
            truncated: true,
          }
        : { ok: true, data, truncated: false };
    } catch (error) {
      const code = codeOf(error);
      if (!code) throw error;
      return { ok: false, code, message: (error as HttpException).message };
    }
  }
}
