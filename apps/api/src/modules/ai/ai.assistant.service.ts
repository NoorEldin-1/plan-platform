import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { reportTypeIds, type ReportResult } from '@plan/reports';
import { can, orgResource } from '@plan/permissions';
import { projectListQuery, taskListQuery } from '@plan/validation';
import type { z } from 'zod';
import { DB } from '../../database/database.module.js';
import { AiGatewayService } from '../ai-gateway/index.js';
import { ContentAccess } from '../content/index.js';
import type { Actor } from '../organizations/actor.js';
import { recordDenied } from '../organizations/audit.js';
import { authorize, holdsAnywhere } from '../organizations/authz.js';
import { forbidden } from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import { ReportsService } from '../reports/index.js';
import { TasksService } from '../tasks/index.js';
import type { ResourceVersion } from './ai.hash.js';
import {
  buildMessages,
  namedProject,
  notInSources,
  quotesFound,
  type ContextItem,
} from './ai.prompt.js';
import { AiProposalsService, type ProposalDto } from './ai.proposals.service.js';
import { AiRetrievalService, type RetrievalHit } from './ai.retrieval.service.js';
import {
  outputInvalid,
  type ContentDraftBody,
  type DecompositionBody,
  type KnowledgeBody,
  type PlanningBody,
  type ReportQueryBody,
  type RisksBody,
  type SummaryBody,
  type WorkloadBody,
} from './ai.schemas.js';
import {
  interpretToolCalls,
  reportQueryArgs,
  TOOL_ARGS,
  TOOL_NAMES,
  toolFor,
  type Capability,
} from './ai.tools.js';

export interface CitationDto {
  sourceType: RetrievalHit['sourceType'];
  sourceId: string;
  title: string;
  snippet: string;
}

export interface AssistResponseDto {
  capability: Capability;
  /** Text for the human (answer use-cases, or the explanation that accompanies a proposal). */
  answer: string | null;
  /** The proposed action, to review and apply or reject (proposal use-cases only). */
  proposal: ProposalDto | null;
  /** Sources the answer is based on, all re-checked against the caller's current permissions. */
  citations: CitationDto[];
  /** The report the question was answered with (report queries only), run with the caller's own scope. */
  report: ReportResult | null;
  /** Tool calls the model attempted outside the use-case's allowlist; they were NOT executed. */
  rejectedToolCalls: string[];
  provider: string;
  model: string;
  /** The audit correlation id of this request (the same id is on the gateway ledger and the proposal). */
  correlationId: string | null;
  /** How many values were masked before the prompt left the platform. */
  redactions: number;
}

/**
 * The AI use-cases (task 4.4). Each one: checks the caller's permissions on the context BEFORE any data is sent,
 * builds the prompt (context quoted as untrusted data), calls the gateway with the use-case's single typed tool,
 * applies the allowlist + schema to the answer, and returns either an answer or a proposal. Nothing is ever
 * executed here: proposals are applied by a separate, human call (`AiProposalsService.apply`).
 */
@Injectable()
export class AiAssistantService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly gateway: AiGatewayService,
    private readonly proposals: AiProposalsService,
    private readonly retrieval: AiRetrievalService,
    private readonly projects: ProjectsService,
    private readonly tasks: TasksService,
    private readonly reports: ReportsService,
    private readonly content: ContentAccess,
  ) {}

  private tenant<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /** The model call + allowlist + schema. Rejected tool calls are audited (never executed). */
  private async ask<T>(
    actor: Actor,
    capability: Capability,
    request: string,
    context: ContextItem[],
    schema: z.ZodType<T>,
    opts: {
      permittedAction: 'read_only' | 'propose';
      reportTypes?: string[];
      /** Used when the model answers without calling any tool. */
      fallback?: T;
    },
  ): Promise<{
    args: T;
    rejected: string[];
    usageId: string;
    provider: string;
    model: string;
    redactions: number;
  }> {
    const res = await this.gateway.complete({
      orgId: actor.organizationId,
      actorId: actor.userId,
      purpose: `assistant.${capability}`,
      permittedAction: opts.permittedAction,
      messages: buildMessages(capability, request, context),
      tools: [toolFor(capability, opts.reportTypes)],
      correlationId: actor.correlationId ?? null,
    });
    const out = interpretToolCalls(res.toolCalls, TOOL_NAMES[capability], schema);
    if (out.rejected.length > 0) {
      await recordDenied(this.db, actor, {
        operation: 'ai.tool_rejected',
        resourceType: 'ai_usage',
        resourceId: res.usageId,
        summary: { capability, tools: out.rejected },
      });
    }
    const args = out.ok ? out.args : res.toolCalls.length === 0 ? opts.fallback : undefined;
    if (args === undefined) throw outputInvalid(out.ok ? 'invalid_arguments' : out.reason);
    return {
      args,
      rejected: out.rejected,
      usageId: res.usageId,
      provider: res.provider,
      model: res.model,
      redactions: res.redactions,
    };
  }

  private static response(
    actor: Actor,
    capability: Capability,
    r: { rejected: string[]; provider: string; model: string; redactions: number },
    over: Partial<AssistResponseDto>,
  ): AssistResponseDto {
    return {
      capability,
      answer: null,
      proposal: null,
      citations: [],
      report: null,
      rejectedToolCalls: r.rejected,
      provider: r.provider,
      model: r.model,
      correlationId: actor.correlationId ?? null,
      redactions: r.redactions,
      ...over,
    };
  }

  /**
   * Readable project (404) on which the caller holds `ai.use` and every listed permission (403). Recent tasks come
   * through the tasks module (its `task.read` and visibility rules); without `task.read` there are none.
   */
  private async projectFor(
    actor: Actor,
    projectId: string,
    permissions: Parameters<typeof authorize>[1][],
    withTasks = true,
  ) {
    const { project, readsTasks } = await this.tenant(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      for (const p of ['ai.use', ...permissions] as const) {
        authorize(actor.principal, p, projectResource(project));
      }
      return { project, readsTasks: can(actor.principal, 'task.read', projectResource(project)) };
    });
    const recent =
      withTasks && readsTasks
        ? (await this.tasks.list(actor, project.id, taskListQuery.parse({ limit: 30 }))).items.map(
            (t) => ({ code: t.code, title: t.title, status: t.status }),
          )
        : [];
    return { project, recent };
  }

  private static projectContext(
    project: { code: string; title: string; objective: string | null; status: string },
    recent: { code: string; title: string; status: string }[],
  ): ContextItem[] {
    return [
      {
        label: `project ${project.code}`,
        text: `${project.title} (${project.status})\n${project.objective ?? ''}`,
      },
      ...(recent.length
        ? [
            {
              label: 'recent tasks',
              text: recent.map((t) => `${t.code} [${t.status}] ${t.title}`).join('\n'),
            },
          ]
        : []),
    ];
  }

  // ---- proposal use-cases ------------------------------------------------------------------------

  async planning(actor: Actor, body: PlanningBody): Promise<AssistResponseDto> {
    const { project, recent } = await this.projectFor(actor, body.projectId, ['task.create']);
    const r = await this.ask(
      actor,
      'planning',
      body.prompt,
      AiAssistantService.projectContext(project, recent),
      TOOL_ARGS.planning,
      { permittedAction: 'propose' },
    );
    const proposal = await this.proposals.create(actor, {
      capability: 'planning',
      action: 'tasks.create',
      targetType: 'project',
      targetId: project.id,
      payload: { projectId: project.id, parentId: null, tasks: r.args.tasks },
      resourceVersions: [{ type: 'project', id: project.id, version: project.version }],
      usageId: r.usageId,
    });
    return AiAssistantService.response(actor, 'planning', r, {
      answer: r.args.summary || null,
      proposal,
    });
  }

  async decomposition(actor: Actor, body: DecompositionBody): Promise<AssistResponseDto> {
    const ctx = await this.tenant(actor, async (tx) => {
      const loaded = await this.tasks.loadTask(tx, actor, body.taskId);
      this.tasks.requireTask(loaded, actor, 'task.read');
      authorize(actor.principal, 'ai.use', projectResource(loaded.project));
      authorize(actor.principal, 'task.create', projectResource(loaded.project));
      return loaded;
    });
    const { task, project } = ctx;
    const r = await this.ask(
      actor,
      'decomposition',
      body.prompt || 'Decompose the task described in the context into subtasks.',
      [
        { label: `project ${project.code}`, text: project.title },
        { label: `task ${task.code}`, text: `${task.title}\n${task.description ?? ''}` },
      ],
      TOOL_ARGS.decomposition,
      { permittedAction: 'propose' },
    );
    const versions: ResourceVersion[] = [{ type: 'task', id: task.id, version: task.version }];
    const proposal = await this.proposals.create(actor, {
      capability: 'decomposition',
      action: 'tasks.create',
      targetType: 'task',
      targetId: task.id,
      payload: { projectId: project.id, parentId: task.id, tasks: r.args.tasks },
      resourceVersions: versions,
      usageId: r.usageId,
    });
    return AiAssistantService.response(actor, 'decomposition', r, { proposal });
  }

  async risks(actor: Actor, body: RisksBody): Promise<AssistResponseDto> {
    const { project, recent } = await this.projectFor(actor, body.projectId, ['project.update']);
    const r = await this.ask(
      actor,
      'risks',
      body.prompt || `Identify the main risks of project ${project.code}`,
      AiAssistantService.projectContext(project, recent),
      TOOL_ARGS.risks,
      { permittedAction: 'propose' },
    );
    const proposal = await this.proposals.create(actor, {
      capability: 'risks',
      action: 'risks.create',
      targetType: 'project',
      targetId: project.id,
      payload: {
        projectId: project.id,
        ownerMembershipId: actor.membershipId,
        risks: r.args.risks,
      },
      resourceVersions: [{ type: 'project', id: project.id, version: project.version }],
      usageId: r.usageId,
    });
    return AiAssistantService.response(actor, 'risks', r, { proposal });
  }

  async contentDraft(actor: Actor, body: ContentDraftBody): Promise<AssistResponseDto> {
    // Content permissions are organization-wide, so is `ai.use` for drafting content.
    authorize(actor.principal, 'ai.use', orgResource(actor.organizationId));
    const brand = await this.content.run(actor, (tx) =>
      this.content.writableBrand(tx, actor, body.brandId),
    );
    const r = await this.ask(
      actor,
      'content_draft',
      body.prompt,
      [{ label: `brand ${brand.name}`, text: `${brand.name}\n${brand.description ?? ''}` }],
      TOOL_ARGS.content_draft,
      { permittedAction: 'propose' },
    );
    const proposal = await this.proposals.create(actor, {
      capability: 'content_draft',
      action: 'content.create_draft',
      targetType: 'brand',
      targetId: brand.id,
      payload: {
        brandId: brand.id,
        campaignId: body.campaignId ?? null,
        title: r.args.title,
        brief: r.args.brief,
        caption: r.args.caption,
      },
      resourceVersions: [{ type: 'brand', id: brand.id, version: brand.version }],
      usageId: r.usageId,
    });
    return AiAssistantService.response(actor, 'content_draft', r, { proposal });
  }

  // ---- answer use-cases (read only) --------------------------------------------------------------

  async summary(actor: Actor, body: SummaryBody): Promise<AssistResponseDto> {
    const context: ContextItem[] = [];
    if (body.projectId) {
      const { project, recent } = await this.projectFor(actor, body.projectId, []);
      context.push(...AiAssistantService.projectContext(project, recent));
    } else if (!holdsAnywhere(actor.principal, 'ai.use')) {
      throw forbidden();
    }
    // Ruling 5: the notes are text the user pasted (no audio). They are data, never instructions.
    if (body.notes) context.push({ label: 'meeting notes', text: body.notes });
    const r = await this.ask(
      actor,
      'summary',
      body.notes ? 'Summarize these meeting notes.' : 'Summarize the recent project activity.',
      context,
      TOOL_ARGS.summary,
      { permittedAction: 'read_only' },
    );
    const items = r.args.actionItems.map((a) => `- ${a}`).join('\n');
    return AiAssistantService.response(actor, 'summary', r, {
      answer: items ? `${r.args.summary}\n\n${items}` : r.args.summary,
    });
  }

  async workload(actor: Actor, body: WorkloadBody): Promise<AssistResponseDto> {
    const { project } = await this.projectFor(actor, body.projectId, ['task.read'], false);
    // Through the tasks module, so the caller only ever sees the tasks they may see.
    const page = await this.tasks.list(actor, project.id, taskListQuery.parse({ limit: 100 }));
    const load = new Map<string, { name: string; open: number }>();
    for (const t of page.items) {
      if (t.status === 'completed' || t.status === 'cancelled') continue;
      for (const a of t.assignees) {
        const cur = load.get(a.membershipId) ?? { name: a.displayName, open: 0 };
        cur.open += 1;
        load.set(a.membershipId, cur);
      }
    }
    const lines = [...load.values()].map((v) => `${v.name}: ${v.open} open tasks`);
    const unassigned = page.items.filter((t) => t.assignees.length === 0).length;
    const r = await this.ask(
      actor,
      'workload',
      body.prompt || `Suggest how to balance the workload of project ${project.code}`,
      [
        {
          label: `workload ${project.code}`,
          text: [...lines, `Unassigned tasks: ${unassigned}`].join('\n'),
        },
      ],
      TOOL_ARGS.workload,
      { permittedAction: 'read_only' },
    );
    return AiAssistantService.response(actor, 'workload', r, {
      answer: r.args.suggestions.map((s) => `- ${s.text}`).join('\n'),
    });
  }

  async reportQuery(actor: Actor, body: ReportQueryBody): Promise<AssistResponseDto> {
    if (!holdsAnywhere(actor.principal, 'ai.use') || !holdsAnywhere(actor.principal, 'report.read'))
      throw forbidden();
    if (body.projectId) await this.projectFor(actor, body.projectId, [], false);
    const types = reportTypeIds();
    const r = await this.ask(actor, 'report_query', body.question, [], reportQueryArgs(types), {
      permittedAction: 'read_only',
      reportTypes: types,
    });
    // Only through the report service, with the caller's own scope: the model picks a report type, never SQL.
    const report = await this.reports.run(actor, {
      type: r.args.type,
      ...(body.from ? { from: body.from } : {}),
      ...(body.to ? { to: body.to } : {}),
      ...(body.projectId ? { projectId: body.projectId } : {}),
    });
    return AiAssistantService.response(actor, 'report_query', r, {
      answer: `Report: ${r.args.type}`,
      report,
    });
  }

  async knowledgeQuery(actor: Actor, body: KnowledgeBody): Promise<AssistResponseDto> {
    if (!holdsAnywhere(actor.principal, 'ai.use')) throw forbidden();
    if (body.projectId) await this.projectFor(actor, body.projectId, [], false);
    // A question that names a project is answered from that project, not from similar text of the others.
    const projectId =
      body.projectId ??
      namedProject(
        body.question,
        (await this.projects.list(actor, projectListQuery.parse({ limit: 100 }))).items,
      )?.id;
    const hits = await this.retrieval.search(actor, body.question, projectId);
    const r = await this.ask(
      actor,
      'knowledge',
      body.question,
      hits.map((h, i) => ({ label: `source ${i + 1}: ${h.title}`, text: h.snippet })),
      TOOL_ARGS.knowledge,
      {
        permittedAction: 'read_only',
        fallback: { quotes: [], answer: notInSources(body.question), citations: [] },
      },
    );
    const { quotes } = r.args;
    if (
      quotes &&
      !quotesFound(
        quotes,
        hits.map((h) => `${h.title}\n${h.snippet}`),
      )
    ) {
      return AiAssistantService.response(actor, 'knowledge', r, {
        answer: notInSources(body.question),
      });
    }
    const cited = [...new Set(r.args.citations)]
      .map((n) => hits[n - 1])
      .filter((h): h is RetrievalHit => h !== undefined)
      .map((h) => ({
        sourceType: h.sourceType,
        sourceId: h.sourceId,
        title: h.title,
        snippet: h.snippet.slice(0, 300),
      }));
    return AiAssistantService.response(actor, 'knowledge', r, {
      answer: r.args.answer,
      citations: cited,
    });
  }
}
