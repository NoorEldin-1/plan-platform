import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import {
  applyTailoring,
  assertTailorable,
  withExtras,
  type CreateProjectProcedureInput,
  type ProcedureDefinition,
  type TailoringAction,
} from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { notFound, unprocessable } from '../organizations/errors.js';
import { ProjectCreateHooks, type CreatedProject } from '../projects/index.js';
import { featureDisabled } from '../tenant-settings/require-feature.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { stageRequired } from './procedures.errors.js';
import { RolesService } from './roles.service.js';
import { TemplatesService } from './templates.service.js';

/** Maps a pure-rule error (`STAGE_REQUIRED:S8`, `MERGE_NOT_ALLOWED:S5->S3`) to the API error. */
export function tailoringError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.startsWith('STAGE_REQUIRED:')) return stageRequired(msg.slice('STAGE_REQUIRED:'.length));
  if (msg.startsWith('MERGE_NOT_ALLOWED:')) {
    return unprocessable('TAILORING_INVALID', 'This merge is not allowed by the procedure', {
      merge: msg.slice('MERGE_NOT_ALLOWED:'.length),
    });
  }
  return e instanceof Error ? e : new Error(msg);
}

/**
 * Lays a delivery procedure out on a new project (inside the project's creation transaction): the four phases, the
 * stages and gates with their criteria and outputs, the project's role holders, the tailoring log, and the version
 * lock. Phase-1 stages open; everything else starts locked.
 */
@Injectable()
export class ProcedureInstantiator implements OnModuleInit {
  constructor(
    private readonly hooks: ProjectCreateHooks,
    private readonly templates: TemplatesService,
    private readonly roles: RolesService,
    private readonly flags: FeatureFlagsService,
  ) {}

  onModuleInit(): void {
    this.hooks.useProcedure((tx, actor, project, input) =>
      this.instantiate(tx, actor, project, input),
    );
  }

  async instantiate(
    tx: Tx,
    actor: Actor,
    project: CreatedProject,
    input: CreateProjectProcedureInput,
  ): Promise<void> {
    const org = actor.organizationId;
    if (!(await this.flags.resolveIn(tx, org)).procedures) throw featureDisabled('procedures');
    await this.templates.seedBuiltins(tx, org);
    const primary = await this.templates.latest(tx, org, input.templateId);

    const actions: {
      action: TailoringAction;
      reason: string;
      kind: 'merge' | 'add_hybrid_track';
    }[] = input.tailoring.map((t) => ({
      action:
        t.action.kind === 'merge'
          ? { kind: 'merge', from: t.action.from, to: t.action.to }
          : { kind: 'add_hybrid_track', fromCode: t.action.fromCode, tracks: t.action.tracks },
      reason: t.reason,
      kind: t.action.kind,
    }));
    for (const code of input.hybridCodes) {
      const second = await tx.procedureTemplate.findFirst({
        where: { organizationId: org, code, archivedAt: null },
        select: { id: true },
      });
      if (!second) throw notFound('Procedure template');
      const { definition } = await this.templates.latest(tx, org, second.id);
      actions.push({
        action: {
          kind: 'add_hybrid_track',
          fromCode: code,
          tracks: definition.tracks,
          extras: definition.extras,
        },
        reason: input.chosenReason,
        kind: 'add_hybrid_track',
      });
    }
    // Fill hybrid actions named in the tailoring list with the second template's extras.
    for (const a of actions) {
      if (a.action.kind !== 'add_hybrid_track' || a.action.extras) continue;
      const second = await tx.procedureTemplate.findFirst({
        where: { organizationId: org, code: a.action.fromCode, archivedAt: null },
        select: { id: true },
      });
      if (!second) throw notFound('Procedure template');
      const { definition } = await this.templates.latest(tx, org, second.id);
      a.action = {
        ...a.action,
        tracks: a.action.tracks.length ? a.action.tracks : definition.tracks,
        extras: definition.extras,
      };
    }

    let tailored: ProcedureDefinition;
    try {
      assertTailorable(actions.map((a) => a.action));
      tailored = withExtras(
        applyTailoring(
          primary.definition,
          actions.map((a) => a.action),
        ),
      );
    } catch (e) {
      throw tailoringError(e);
    }

    if (input.roles.length) await this.roles.assertHolders(tx, org, input.roles);
    const holders = await this.roles.resolveForProject(tx, org, input.roles);
    // The project owner is the person who creates the project unless a default or the request says otherwise.
    const owner = holders.project_owner;
    if (
      !owner.membershipId &&
      !owner.teamId &&
      !input.roles.some((r) => r.role === 'project_owner')
    ) {
      holders.project_owner = { membershipId: actor.membershipId, teamId: null };
    }

    await this.layout(tx, org, project.id, tailored, holders);

    for (const [role, h] of Object.entries(holders)) {
      if (!h.membershipId && !h.teamId) continue;
      await tx.projectRole.create({
        data: {
          organizationId: org,
          projectId: project.id,
          role,
          membershipId: h.membershipId,
          teamId: h.teamId,
        },
      });
    }
    // Role holders work on their stages, so they become project members (contributors) when they are not yet.
    const people = [
      ...new Set(Object.values(holders).flatMap((h) => (h.membershipId ? [h.membershipId] : []))),
    ];
    if (people.length) {
      const existing = new Set(
        (
          await tx.projectMember.findMany({
            where: { organizationId: org, projectId: project.id, membershipId: { in: people } },
            select: { membershipId: true },
          })
        ).map((m) => m.membershipId),
      );
      const add = people.filter((p) => !existing.has(p));
      if (add.length) {
        await tx.projectMember.createMany({
          data: add.map((membershipId) => ({
            organizationId: org,
            projectId: project.id,
            membershipId,
            role: 'contributor' as const,
          })),
        });
      }
    }

    for (const a of actions) {
      await tx.tailoringLog.create({
        data: {
          organizationId: org,
          projectId: project.id,
          action: a.kind,
          payload: (a.action.kind === 'merge'
            ? { from: a.action.from, to: a.action.to }
            : { fromCode: a.action.fromCode, tracks: a.action.tracks }) as Prisma.InputJsonValue,
          reason: a.reason,
          actorMembershipId: actor.membershipId,
        },
      });
    }

    const hybrid = [
      ...new Set(
        actions.flatMap((a) => (a.action.kind === 'add_hybrid_track' ? [a.action.fromCode] : [])),
      ),
    ];
    await tx.project.updateMany({
      where: { organizationId: org, id: project.id },
      data: {
        procedureTemplateVersionId: primary.versionId,
        procedurePrimaryCode: primary.template.code,
        procedureHybridCodes: hybrid,
      },
    });
    if (input.recommendationId) {
      const rec = await tx.templateRecommendation.updateMany({
        where: { organizationId: org, id: input.recommendationId, projectId: null },
        data: {
          projectId: project.id,
          chosenCode: primary.template.code,
          chosenReason: input.chosenReason,
        },
      });
      if (rec.count !== 1) throw notFound('Template recommendation');
    }
    await recordChange(tx, actor, {
      operation: 'procedure.project.instantiated',
      resourceType: 'project',
      resourceId: project.id,
      summary: {
        templateId: primary.template.id,
        code: primary.template.code,
        versionId: primary.versionId,
        chosenReason: input.chosenReason,
        tailoring: actions.map((a) =>
          a.action.kind === 'merge' ? `${a.action.from}->${a.action.to}` : `+${a.action.fromCode}`,
        ),
      },
    });
  }

  /** Phases, stages (in order, each followed by its gate), criteria and outputs. */
  private async layout(
    tx: Tx,
    org: string,
    projectId: string,
    def: ProcedureDefinition,
    holders: Awaited<ReturnType<RolesService['resolveForProject']>>,
  ): Promise<void> {
    const start = await tx.projectPhase.count({ where: { organizationId: org, projectId } });
    const phases = [...def.phases].sort((a, b) => a.position - b.position);
    const firstPhase = phases[0]?.key;
    let position = 0;
    for (const [i, p] of phases.entries()) {
      const phase = await tx.projectPhase.create({
        data: {
          organizationId: org,
          projectId,
          name: p.name,
          nameAr: p.nameAr,
          position: start + i,
        },
      });
      for (const s of def.stages.filter((x) => x.phaseKey === p.key)) {
        const stage = await tx.projectStage.create({
          data: {
            organizationId: org,
            projectId,
            phaseId: phase.id,
            code: s.code,
            kind: 'stage',
            name: s.name,
            nameAr: s.nameAr,
            position: position++,
            weight: s.weight,
            ownerRole: s.ownerRole,
            assigneeMembershipId: holders[s.ownerRole]?.membershipId ?? null,
            status: s.mergedInto ? 'merged' : p.key === firstPhase ? 'open' : 'locked',
            mergedIntoCode: s.mergedInto ?? null,
            profileSections: s.profileSections ?? [],
          },
        });
        if (s.criteria.length) {
          await tx.stageCriterion.createMany({
            data: s.criteria.map((c, k) => ({
              organizationId: org,
              stageId: stage.id,
              key: c.key,
              text: c.text,
              textAr: c.textAr,
              position: k,
            })),
          });
        }
        if (s.outputs.length) {
          await tx.stageOutput.createMany({
            data: s.outputs.map((o, k) => ({
              organizationId: org,
              stageId: stage.id,
              key: o.key,
              name: o.name,
              nameAr: o.nameAr,
              required: o.required,
              position: k,
            })),
          });
        }
      }
      for (const g of def.gates.filter((x) => x.afterPhaseKey === p.key)) {
        await tx.projectStage.create({
          data: {
            organizationId: org,
            projectId,
            phaseId: phase.id,
            code: g.code,
            kind: 'gate',
            name: g.name,
            nameAr: g.nameAr,
            position: position++,
            weight: 0,
            ownerRole: g.approverRole,
            status: 'locked',
            approvalMode: g.mode,
          },
        });
      }
    }
  }
}
