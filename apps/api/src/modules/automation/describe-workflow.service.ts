import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { orgResource } from '@plan/permissions';
import { AUTOMATION_LIMITS, projectListQuery } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { AiGatewayService, parseJsonAnswer } from '../ai-gateway/index.js';
import type { Actor } from '../organizations/actor.js';
import { authorize } from '../organizations/authz.js';
import { unprocessable } from '../organizations/errors.js';
import { ProjectsService } from '../projects/index.js';
import { FeatureFlagsService, featureDisabled } from '../tenant-settings/index.js';
import { AutomationRegistry } from './actions/registry.js';
import type { DefinitionIssue } from './automation.errors.js';
import { AutomationService, type WorkflowDto } from './automation.service.js';
import {
  buildAliases,
  DESCRIBE_LIMITS,
  describeSystemPrompt,
  draftAnswer,
  fixRecipients,
  lateNote,
  resolveAliases,
  unnamedRefs,
  type DescribeWorkflowBody,
  type DraftAnswer,
} from './describe-workflow.js';
import { validateDefinition } from './engine/validator.js';

export const DESCRIBE_PURPOSE = 'automation.describe';
const DESCRIBE_MAX_TOKENS = 1500;

export interface DescribedWorkflowDto {
  /** The saved draft. It does nothing until it is published and enabled. */
  workflow: WorkflowDto;
  /** What it will do, in plain sentences. */
  steps: string[];
  /** What the person should check or decide. */
  questions: string[];
  valid: boolean;
  issues: DefinitionIssue[];
}

/**
 * Builds a workflow from a description (AI required). The answer is validated like any hand-made definition, with one
 * repair round, and saved as a DRAFT: publishing and enabling stay separate human decisions.
 */
@Injectable()
export class DescribeWorkflowService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly automation: AutomationService,
    private readonly registry: AutomationRegistry,
    private readonly projects: ProjectsService,
    private readonly gateway: AiGatewayService,
    private readonly flags: FeatureFlagsService,
  ) {}

  async build(actor: Actor, body: DescribeWorkflowBody): Promise<DescribedWorkflowDto> {
    const org = actor.organizationId;
    authorize(actor.principal, 'automation.manage', orgResource(org));
    authorize(actor.principal, 'ai.use', orgResource(org));
    if (!(await this.flags.isEnabled(org, 'ai'))) throw featureDisabled('ai');

    // Projects through their own module: only the ones the caller may see are named to the model.
    const projects = (
      await this.projects.list(actor, projectListQuery.parse({ limit: DESCRIBE_LIMITS.projects }))
    ).items;
    const { members, destinations, templates } = await withTenant(
      org,
      actor.userId,
      async (tx) => ({
        members: await tx.membership.findMany({
          where: { organizationId: org, status: 'active' },
          select: { id: true, user: { select: { displayName: true } } },
          orderBy: { createdAt: 'asc' },
          take: DESCRIBE_LIMITS.members,
        }),
        destinations: await tx.automationDestination.findMany({
          where: { organizationId: org, enabled: true },
          select: { id: true, name: true },
          take: DESCRIBE_LIMITS.destinations,
        }),
        templates: await tx.approvalTemplate.findMany({
          where: { organizationId: org },
          select: { key: true, name: true },
          take: DESCRIBE_LIMITS.templates,
        }),
      }),
      { db: this.db },
    );
    const { ids, listing } = buildAliases({
      me: actor.membershipId,
      projects: projects.map((p) => ({ id: p.id, name: p.title })),
      members: members.map((m) => ({ id: m.id, name: m.user.displayName })),
      destinations,
    });

    const system = describeSystemPrompt(this.registry.describe(), body, new Date());
    const request = JSON.stringify({
      description: body.description,
      ...listing,
      approvalTemplates: templates.map((t) => `${t.key} = ${t.name}`),
    });
    let answer = await this.ask(actor, system, request);
    let check = answer && this.check(answer, ids);
    const guesses = (a: DraftAnswer) => unnamedRefs(a.definition, listing, body.description);
    const doubts = answer ? guesses(answer) : [];
    if (!check || check.issues.length || doubts.length) {
      const problems = check
        ? [...check.issues, ...doubts]
        : [{ path: '_', message: 'not the requested JSON' }];
      const again = await this.ask(
        actor,
        system,
        `${request}\nYour previous answer: ${JSON.stringify(answer ?? null)}\nFix these problems and return the whole JSON again: ${JSON.stringify(problems.slice(0, 10))}`,
      );
      const second = again && this.check(again, ids);
      // A doubt is settled by asking once, so the second answer wins unless it is less valid.
      if (again && second && (!check || second.issues.length <= check.issues.length)) {
        answer = again;
        check = second;
      }
    }
    if (!answer || !check) {
      throw unprocessable(
        'AUTOMATION_NOT_UNDERSTOOD',
        'The description could not be turned into a workflow; say when it starts and what it should do',
      );
    }
    const workflow = await this.automation.create(actor, {
      name: answer.name.slice(0, AUTOMATION_LIMITS.name),
      description: body.description.slice(0, AUTOMATION_LIMITS.description),
      definition: check.definition,
    });
    const late = lateNote(body.description, check.definition, body.locale);
    return {
      workflow,
      steps: late?.steps ?? answer.steps,
      questions: late ? [late.question] : answer.questions,
      valid: check.issues.length === 0,
      issues: check.issues,
    };
  }

  private check(answer: DraftAnswer, ids: Map<string, string>) {
    const definition = fixRecipients(
      resolveAliases(answer.definition, ids) as Record<string, unknown>,
    );
    const r = validateDefinition(definition, this.registry);
    return { definition, issues: r.ok ? [] : r.issues };
  }

  /** Null when the answer is not usable; an unavailable or refused AI is an error the person must see. */
  private async ask(actor: Actor, system: string, user: string): Promise<DraftAnswer | null> {
    const res = await this.gateway.complete({
      orgId: actor.organizationId,
      actorId: actor.userId,
      purpose: DESCRIBE_PURPOSE,
      permittedAction: 'propose',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      correlationId: actor.correlationId ?? null,
      maxTokens: DESCRIBE_MAX_TOKENS,
    });
    return parseJsonAnswer(res.content, draftAnswer);
  }
}
