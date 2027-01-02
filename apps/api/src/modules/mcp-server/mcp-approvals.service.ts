import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { DB } from '../../database/database.module.js';
import { maskArgs, type ToolDef } from '../agent-tools/index.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { conflict, notFound } from '../organizations/errors.js';
import { ProjectsService } from '../projects/index.js';
import type { McpConfirmations } from './mcp-confirmation.js';
import { MCP_CONFIRMATIONS } from './mcp-server.tokens.js';

/** How long a request waits for its person, an approval for its call, and a refusal blocks the same call. */
export const APPROVAL_TTL_MS = 15 * 60_000;
/** Requests one person may have waiting: an app in a loop cannot fill the page. */
export const MAX_WAITING_APPROVALS = 30;
const KEEP_MS = 30 * 86_400_000;

export interface McpApprovalDto {
  id: string;
  tool: string;
  /** Plain text, one line per argument; secrets are hidden. */
  summary: string;
  clientName: string | null;
  /** Approving deletes something or takes access away: the page asks once more. */
  destructive: boolean;
  createdAt: string;
  expiresAt: string;
}

export type ApprovalGate =
  | { state: 'approved' }
  | { state: 'rejected' }
  | { state: 'pending'; id: string; summary: string; expiresInSeconds: number };

const DESTRUCTIVE = /^(delete|revoke|suspend|transfer|release|disconnect)_|^transition_project$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUMMARY_MAX = 1000;
const VALUE_MAX = 200;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

type RecordKind =
  'task' | 'project' | 'member' | 'role' | 'file' | 'comment' | 'message' | 'template' | 'account';

/** What the `id` of a protected tool names; the other id arguments say it themselves. */
const ID_OF: Readonly<Record<string, RecordKind>> = {
  delete_task: 'task',
  delete_project: 'project',
  transition_project: 'project',
  delete_file: 'file',
  delete_comment: 'comment',
  delete_chat_message: 'message',
  delete_task_template: 'template',
  suspend_member: 'member',
  grant_role: 'member',
  revoke_role_grant: 'member',
  update_role: 'role',
  disconnect_social_account: 'account',
};
const ARG_KIND: Readonly<Record<string, RecordKind>> = {
  projectId: 'project',
  taskId: 'task',
  membershipId: 'member',
  successorMembershipId: 'member',
  roleId: 'role',
  demoteToRoleId: 'role',
};

/**
 * Approval of protected MCP actions by the person themselves, in Plane. The app that asks gets a link, never
 * anything it could answer with: text planted in a task can make an AI ask, but not decide.
 */
@Injectable()
export class McpApprovalsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(MCP_CONFIRMATIONS) private readonly confirmations: McpConfirmations,
    private readonly notifications: NotificationsService,
    private readonly projects: ProjectsService,
  ) {}

  /** Overridable in tests. */
  clock: () => Date = () => new Date();

  private tenant<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /**
   * May this exact call run now? An approval is used up by the answer `approved`. Otherwise there is one waiting
   * request for the call afterwards, and its person has been told.
   */
  async gate(
    actor: Actor,
    def: ToolDef,
    args: Record<string, unknown>,
    clientName?: string,
  ): Promise<ApprovalGate> {
    const now = this.clock();
    const own = { organizationId: actor.organizationId, userId: actor.userId };
    const call = { ...own, tool: def.name, argsHash: this.confirmations.fingerprint(args) };
    return this.tenant(actor, async (tx) => {
      // One at a time per person: the limit is a count, and a call must not open two requests.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`mcp_approvals:${actor.organizationId}:${actor.userId}`}))`;
      const used = await tx.mcpActionApproval.updateMany({
        where: { ...call, status: 'approved', expiresAt: { gt: now } },
        data: { status: 'used' },
      });
      if (used.count > 0) return { state: 'approved' };
      const refused = await tx.mcpActionApproval.count({
        where: { ...call, status: 'rejected', expiresAt: { gt: now } },
      });
      if (refused > 0) return { state: 'rejected' };

      await tx.mcpActionApproval.updateMany({
        where: { ...own, status: { in: ['pending', 'approved'] }, expiresAt: { lte: now } },
        data: { status: 'expired' },
      });
      await tx.mcpActionApproval.deleteMany({
        where: {
          ...own,
          status: { in: ['used', 'rejected', 'expired'] },
          createdAt: { lt: new Date(now.getTime() - KEEP_MS) },
        },
      });
      const waiting = await tx.mcpActionApproval.findFirst({
        where: { ...call, status: 'pending' },
      });
      if (waiting) return pending(waiting, now);
      if (
        (await tx.mcpActionApproval.count({ where: { ...own, status: 'pending' } })) >=
        MAX_WAITING_APPROVALS
      )
        throw conflict(
          'MCP_APPROVALS_LIMIT',
          `${MAX_WAITING_APPROVALS} actions already wait for approval; decide those first`,
        );

      const row = await tx.mcpActionApproval.create({
        data: {
          ...call,
          summary: await this.summarize(tx, actor, def, args),
          clientName: clientName?.slice(0, 60) ?? null,
          createdAt: now,
          expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS),
        },
      });
      await this.notifications.notify(
        tx,
        {
          organizationId: actor.organizationId,
          ...(actor.correlationId ? { correlationId: actor.correlationId } : {}),
        },
        {
          eventType: 'mcp.approval_requested',
          category: 'task', // in the app only: the request is gone in 15 minutes
          recipients: [actor.userId],
          title: {
            en: 'An AI app is waiting for your approval',
            ar: 'تطبيق ذكاء اصطناعي بانتظار موافقتك',
          },
          link: approvalPath(row.id),
          dedupKey: `mcp-approval:${row.id}`,
        },
      );
      return pending(row, now);
    });
  }

  /** The caller's own requests that still wait, oldest first. */
  async list(actor: Actor): Promise<{ items: McpApprovalDto[] }> {
    const rows = await this.tenant(actor, (tx) =>
      tx.mcpActionApproval.findMany({
        where: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          status: 'pending',
          expiresAt: { gt: this.clock() },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    return {
      items: rows.map((r) => ({
        id: r.id,
        tool: r.tool,
        summary: r.summary,
        clientName: r.clientName,
        destructive: DESTRUCTIVE.test(r.tool),
        createdAt: r.createdAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
      })),
    };
  }

  /** Decides one of the caller's own requests. Someone else's (or an unknown id) is 404, one that is over 409. */
  async decide(
    actor: Actor,
    id: string,
    decision: 'approved' | 'rejected',
  ): Promise<{ id: string; status: 'approved' | 'rejected' }> {
    const now = this.clock();
    return this.tenant(actor, async (tx) => {
      const where = { id, organizationId: actor.organizationId, userId: actor.userId };
      const row = await tx.mcpActionApproval.findFirst({ where });
      if (!row) throw notFound('Approval');
      const { count } = await tx.mcpActionApproval.updateMany({
        where: { ...where, status: 'pending', expiresAt: { gt: now } },
        data: {
          status: decision,
          decidedAt: now,
          expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS),
        },
      });
      if (count === 0)
        throw conflict('MCP_APPROVAL_CLOSED', 'This request was already decided or has expired');
      await recordChange(tx, actor, {
        operation: decision === 'approved' ? 'mcp_approval.approve' : 'mcp_approval.reject',
        resourceType: 'mcp_approval',
        resourceId: id,
        summary: { tool: row.tool, client: row.clientName },
      });
      return { id, status: decision };
    });
  }

  /** What the person reads before they decide: the records by name, the other arguments as they are. */
  private async summarize(
    tx: Tx,
    actor: Actor,
    def: ToolDef,
    args: Record<string, unknown>,
  ): Promise<string> {
    const lines: string[] = [];
    for (const [key, value] of Object.entries(maskArgs(def, args))) {
      if (value === undefined || key === 'expectedVersion') continue;
      if (typeof value === 'string' && UUID.test(value)) {
        const kind = key === 'id' ? ID_OF[def.name] : ARG_KIND[key];
        const name = kind ? await this.nameOf(tx, actor, kind, value.toLowerCase()) : null;
        lines.push(name ? `${kind}: ${clip(name, VALUE_MAX)}` : `${key}: ${value}`);
        continue;
      }
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      lines.push(`${key}: ${clip(text.replace(/\s+/g, ' '), VALUE_MAX)}`);
    }
    return clip(lines.join('\n'), SUMMARY_MAX);
  }

  /** The name of a record the person can see; null otherwise (the id is shown then). */
  private async nameOf(tx: Tx, actor: Actor, kind: RecordKind, id: string): Promise<string | null> {
    const where = { id, organizationId: actor.organizationId };
    const inProject = async (projectId: string): Promise<string | null> => {
      const project = await this.projects.loadReadable(tx, actor, projectId).catch(() => null);
      return project ? `${project.code} ${project.title}` : null;
    };
    switch (kind) {
      case 'project':
        return inProject(id);
      case 'task': {
        const task = await tx.task.findFirst({ where });
        if (!task) return null;
        const project = await inProject(task.projectId);
        return project ? `${task.code} ${task.title} (${project})` : null;
      }
      case 'template': {
        const template = await tx.taskTemplate.findFirst({ where });
        if (!template) return null;
        const project = await inProject(template.projectId);
        return project ? `${template.name} (${project})` : null;
      }
      case 'comment': {
        const comment = await tx.comment.findFirst({ where });
        if (!comment) return null;
        const project = await inProject(comment.projectId);
        return project ? `“${clip(comment.bodyText, 120)}” (${project})` : null;
      }
      case 'message': // private conversations are hidden by the database
        return (await tx.chatMessage.findFirst({ where }))?.bodyText ?? null;
      case 'member': {
        const member = await tx.membership.findFirst({
          where,
          select: { user: { select: { displayName: true, email: true } } },
        });
        return member ? `${member.user.displayName} (${member.user.email})` : null;
      }
      case 'role':
        return (await tx.role.findFirst({ where }))?.name ?? null;
      case 'account': {
        const account = await tx.socialAccount.findFirst({ where });
        return account ? `${account.provider} ${account.displayName}` : null;
      }
      case 'file': // the name alone may say something; only its uploader and project readers get it
        return this.fileName(tx, actor, id);
    }
  }

  private async fileName(tx: Tx, actor: Actor, id: string): Promise<string | null> {
    const file = await tx.storedFile.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!file) return null;
    if (file.uploadedByMembershipId === actor.membershipId) return file.fileName;
    if (!file.resourceType.startsWith('project')) return null;
    const project = await this.projects.loadReadable(tx, actor, file.resourceId).catch(() => null);
    return project ? `${file.fileName} (${project.code} ${project.title})` : null;
  }
}

/** Where the person decides, inside the app. */
export const approvalPath = (id: string): string => `/me/connections?approval=${id}`;

const pending = (
  row: { id: string; summary: string; expiresAt: Date },
  now: Date,
): ApprovalGate => ({
  state: 'pending',
  id: row.id,
  summary: row.summary,
  expiresInSeconds: Math.max(1, Math.round((row.expiresAt.getTime() - now.getTime()) / 1000)),
});
