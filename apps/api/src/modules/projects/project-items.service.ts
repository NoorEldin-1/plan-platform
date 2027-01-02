import { assertNoLegalHold } from '../legal-holds/legal-hold.guard.js';
import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import { CHAT_EVENTS } from '@plan/validation';
import type {
  AddProjectMemberInput,
  CreateDeliverableInput,
  CreateMilestoneInput,
  CreatePhaseInput,
  UpdateDeliverableInput,
  UpdateMilestoneInput,
  UpdatePhaseInput,
  UpdateProjectMemberInput,
} from '@plan/validation';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { notFound } from '../organizations/errors.js';
import {
  toDeliverableDto,
  toMemberDto,
  toMilestoneDto,
  toPhaseDto,
  type DeliverableDto,
  type MemberDto,
  type MilestoneDto,
  type PhaseDto,
} from './projects.dto.js';
import {
  alreadyMember,
  isUniqueViolation,
  ownerLocked,
  referenceInvalid,
} from './projects.errors.js';
import { ProjectsService } from './projects.service.js';
import { RealtimeService } from '../../realtime/realtime.service.js';

const MEMBER_INCLUDE = { membership: { include: { user: true } } } as const;

/**
 * Members, phases, milestones and deliverables of a project. Reads need access to the project; writes need
 * `project.update` (members: `project.manage_members`) and a project that is not archived.
 */
@Injectable()
export class ProjectItemsService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly realtime: RealtimeService,
  ) {}

  // ---- members -----------------------------------------------------------------------------------

  async listMembers(actor: Actor, projectId: string): Promise<MemberDto[]> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadReadable(tx, actor, projectId);
      return p.members
        .map((m) => toMemberDto(m, p.ownerMembershipId))
        .sort(
          (a, b) =>
            Number(b.isOwner) - Number(a.isOwner) || a.displayName.localeCompare(b.displayName),
        );
    });
  }

  async addMember(
    actor: Actor,
    projectId: string,
    input: AddProjectMemberInput,
  ): Promise<MemberDto> {
    try {
      return await this.projects.run(actor, async (tx) => {
        const p = await this.projects.loadWritable(tx, actor, projectId, 'project.manage_members');
        await this.projects.assertActiveMembers(tx, actor, [input.membershipId]);
        if (p.members.some((m) => m.membershipId === input.membershipId)) throw alreadyMember();
        const created = await tx.projectMember.create({
          data: {
            organizationId: actor.organizationId,
            projectId,
            membershipId: input.membershipId,
            role: input.role,
          },
          include: MEMBER_INCLUDE,
        });
        await recordChange(tx, actor, {
          operation: 'project.member.add',
          resourceType: 'project',
          resourceId: projectId,
          summary: { after: { membershipId: input.membershipId, role: input.role } },
          eventType: 'project.member_added',
        });
        return toMemberDto(created, p.ownerMembershipId);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw alreadyMember();
      throw e;
    }
  }

  async updateMember(
    actor: Actor,
    projectId: string,
    membershipId: string,
    input: UpdateProjectMemberInput,
  ): Promise<MemberDto> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.manage_members');
      const current = p.members.find((m) => m.membershipId === membershipId);
      if (!current) throw notFound('Project member');
      if (membershipId === p.ownerMembershipId) throw ownerLocked();
      const updated = await tx.projectMember.update({
        where: { id: current.id },
        data: { role: input.role },
        include: MEMBER_INCLUDE,
      });
      await recordChange(tx, actor, {
        operation: 'project.member.update',
        resourceType: 'project',
        resourceId: projectId,
        summary: { membershipId, before: { role: current.role }, after: { role: input.role } },
      });
      return toMemberDto(updated, p.ownerMembershipId);
    });
  }

  async removeMember(actor: Actor, projectId: string, membershipId: string): Promise<void> {
    const { userId, channelId } = await this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.manage_members');
      const current = p.members.find((m) => m.membershipId === membershipId);
      if (!current) throw notFound('Project member');
      if (membershipId === p.ownerMembershipId) throw ownerLocked();
      await assertNoLegalHold(tx, actor.organizationId, { projectId });
      await tx.projectMember.delete({ where: { id: current.id } });
      await recordChange(tx, actor, {
        operation: 'project.member.remove',
        resourceType: 'project',
        resourceId: projectId,
        summary: { before: { membershipId, role: current.role } },
        eventType: 'project.member_removed',
      });
      const channel = await tx.chatChannel.findFirst({
        where: { organizationId: actor.organizationId, projectId },
        select: { id: true },
      });
      return { userId: current.membership.userId, channelId: channel?.id };
    });
    this.realtime.revalidateUser(actor.organizationId, userId);
    if (!channelId) return;
    // The project's conversation stops reaching their open tabs now, not at the next periodic check.
    this.realtime.evictFromResource(actor.organizationId, userId, 'chat_channel', channelId);
    // Their list is loaded again; somebody who still reads the project another way joins the room again.
    await this.realtime
      .publish(realtimeRooms.user(actor.organizationId, userId), CHAT_EVENTS.channels, {})
      .catch(() => undefined);
  }

  // ---- phases ------------------------------------------------------------------------------------

  async createPhase(actor: Actor, projectId: string, input: CreatePhaseInput): Promise<PhaseDto> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const created = await tx.projectPhase.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          name: input.name,
          nameAr: input.nameAr ?? null,
          position: p.phases.length,
        },
      });
      await this.audit(tx, actor, projectId, 'project.phase.create', {
        after: { name: created.name },
      });
      return toPhaseDto(created);
    });
  }

  async updatePhase(
    actor: Actor,
    projectId: string,
    phaseId: string,
    input: UpdatePhaseInput,
  ): Promise<PhaseDto[]> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const current = p.phases.find((x) => x.id === phaseId);
      if (!current) throw notFound('Phase');
      await tx.projectPhase.update({
        where: { id: phaseId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
        },
      });
      if (input.position !== undefined) {
        const ordered = [...p.phases].sort((a, b) => a.position - b.position);
        ordered.splice(
          ordered.findIndex((x) => x.id === phaseId),
          1,
        );
        ordered.splice(Math.min(input.position, ordered.length), 0, current);
        for (const [i, ph] of ordered.entries()) {
          if (ph.position !== i)
            await tx.projectPhase.update({ where: { id: ph.id }, data: { position: i } });
        }
      }
      await this.audit(tx, actor, projectId, 'project.phase.update', {
        phaseId,
        fields: Object.keys(input),
      });
      const all = await tx.projectPhase.findMany({
        where: { projectId, organizationId: actor.organizationId },
        orderBy: { position: 'asc' },
      });
      return all.map(toPhaseDto);
    });
  }

  async deletePhase(actor: Actor, projectId: string, phaseId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const current = p.phases.find((x) => x.id === phaseId);
      if (!current) throw notFound('Phase');
      await assertNoLegalHold(tx, actor.organizationId, { projectId });
      // milestones keep existing; they just lose the phase
      await tx.milestone.updateMany({
        where: { phaseId, projectId, organizationId: actor.organizationId },
        data: { phaseId: null },
      });
      await tx.projectPhase.delete({ where: { id: phaseId } });
      const rest = p.phases.filter((x) => x.id !== phaseId).sort((a, b) => a.position - b.position);
      for (const [i, ph] of rest.entries()) {
        if (ph.position !== i)
          await tx.projectPhase.update({ where: { id: ph.id }, data: { position: i } });
      }
      await this.audit(tx, actor, projectId, 'project.phase.delete', {
        before: { name: current.name },
      });
    });
  }

  // ---- milestones --------------------------------------------------------------------------------

  async createMilestone(
    actor: Actor,
    projectId: string,
    input: CreateMilestoneInput,
  ): Promise<MilestoneDto> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      if (input.phaseId && !p.phases.some((x) => x.id === input.phaseId)) {
        throw referenceInvalid('phaseId', 'The phase does not belong to this project');
      }
      const created = await tx.milestone.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          phaseId: input.phaseId ?? null,
          name: input.name,
          nameAr: input.nameAr ?? null,
          dueDate: new Date(input.dueDate),
        },
      });
      await this.audit(tx, actor, projectId, 'project.milestone.create', {
        after: { name: created.name, dueDate: input.dueDate },
      });
      return toMilestoneDto(created);
    });
  }

  async updateMilestone(
    actor: Actor,
    projectId: string,
    milestoneId: string,
    input: UpdateMilestoneInput,
  ): Promise<MilestoneDto> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const current = p.milestones.find((x) => x.id === milestoneId);
      if (!current) throw notFound('Milestone');
      if (input.phaseId && !p.phases.some((x) => x.id === input.phaseId)) {
        throw referenceInvalid('phaseId', 'The phase does not belong to this project');
      }
      const updated = await tx.milestone.update({
        where: { id: milestoneId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
          ...(input.dueDate !== undefined ? { dueDate: new Date(input.dueDate) } : {}),
          ...(input.phaseId !== undefined ? { phaseId: input.phaseId } : {}),
          ...(input.status !== undefined && input.status !== current.status
            ? { status: input.status, achievedAt: input.status === 'achieved' ? new Date() : null }
            : {}),
        },
      });
      await this.audit(tx, actor, projectId, 'project.milestone.update', {
        milestoneId,
        fields: Object.keys(input),
        ...(input.status !== undefined ? { status: input.status } : {}),
      });
      if (input.status === 'achieved' && current.status !== 'achieved')
        await tx.outboxEvent.create({
          data: {
            organizationId: actor.organizationId,
            eventType: 'project.milestone_achieved',
            resourceId: projectId,
            payload: {
              milestoneId,
              name: updated.name,
              nameAr: updated.nameAr,
              actorMembershipId: actor.membershipId,
            },
            correlationId: actor.correlationId ?? null,
          },
        });
      return toMilestoneDto(updated);
    });
  }

  async deleteMilestone(actor: Actor, projectId: string, milestoneId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const current = p.milestones.find((x) => x.id === milestoneId);
      if (!current) throw notFound('Milestone');
      await assertNoLegalHold(tx, actor.organizationId, { projectId });
      await tx.deliverable.updateMany({
        where: { milestoneId, projectId, organizationId: actor.organizationId },
        data: { milestoneId: null },
      });
      await tx.milestone.delete({ where: { id: milestoneId } });
      await this.audit(tx, actor, projectId, 'project.milestone.delete', {
        before: { name: current.name },
      });
    });
  }

  // ---- deliverables ------------------------------------------------------------------------------

  async createDeliverable(
    actor: Actor,
    projectId: string,
    input: CreateDeliverableInput,
  ): Promise<DeliverableDto> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      if (input.milestoneId && !p.milestones.some((x) => x.id === input.milestoneId)) {
        throw referenceInvalid('milestoneId', 'The milestone does not belong to this project');
      }
      const created = await tx.deliverable.create({
        data: {
          organizationId: actor.organizationId,
          projectId,
          milestoneId: input.milestoneId ?? null,
          name: input.name,
          nameAr: input.nameAr ?? null,
          required: input.required,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
        },
      });
      await this.audit(tx, actor, projectId, 'project.deliverable.create', {
        after: { name: created.name, required: created.required },
      });
      return toDeliverableDto(created);
    });
  }

  async updateDeliverable(
    actor: Actor,
    projectId: string,
    deliverableId: string,
    input: UpdateDeliverableInput,
  ): Promise<DeliverableDto> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const current = p.deliverables.find((x) => x.id === deliverableId);
      if (!current) throw notFound('Deliverable');
      if (input.milestoneId && !p.milestones.some((x) => x.id === input.milestoneId)) {
        throw referenceInvalid('milestoneId', 'The milestone does not belong to this project');
      }
      const updated = await tx.deliverable.update({
        where: { id: deliverableId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
          ...(input.required !== undefined ? { required: input.required } : {}),
          ...(input.dueDate !== undefined
            ? { dueDate: input.dueDate ? new Date(input.dueDate) : null }
            : {}),
          ...(input.milestoneId !== undefined ? { milestoneId: input.milestoneId } : {}),
          ...(input.status !== undefined && input.status !== current.status
            ? { status: input.status, completedAt: input.status === 'done' ? new Date() : null }
            : {}),
        },
      });
      await this.audit(tx, actor, projectId, 'project.deliverable.update', {
        deliverableId,
        fields: Object.keys(input),
        ...(input.status !== undefined ? { status: input.status } : {}),
      });
      return toDeliverableDto(updated);
    });
  }

  async deleteDeliverable(actor: Actor, projectId: string, deliverableId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const p = await this.projects.loadWritable(tx, actor, projectId, 'project.update');
      const current = p.deliverables.find((x) => x.id === deliverableId);
      if (!current) throw notFound('Deliverable');
      await assertNoLegalHold(tx, actor.organizationId, { projectId });
      await tx.deliverable.delete({ where: { id: deliverableId } });
      await this.audit(tx, actor, projectId, 'project.deliverable.delete', {
        before: { name: current.name },
      });
    });
  }

  private audit(
    tx: Tx,
    actor: Actor,
    projectId: string,
    operation: string,
    summary: Record<string, unknown>,
  ): Promise<void> {
    return recordChange(tx, actor, {
      operation,
      resourceType: 'project',
      resourceId: projectId,
      summary: summary as never,
    });
  }
}
