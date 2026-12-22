import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  addProjectMember,
  createDeliverable,
  createMilestone,
  createPhase,
  createProject,
  createProjectTemplate,
  projectListQuery,
  transitionProject,
  updateDeliverable,
  updateMilestone,
  updatePhase,
  updateProject,
  updateProjectMember,
  type AddProjectMemberInput,
  type CreateDeliverableInput,
  type CreateMilestoneInput,
  type CreatePhaseInput,
  type CreateProjectInput,
  type CreateProjectTemplateInput,
  type ProjectListQuery,
  type TransitionProjectInput,
  type UpdateDeliverableInput,
  type UpdateMilestoneInput,
  type UpdatePhaseInput,
  type UpdateProjectInput,
  type UpdateProjectMemberInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { ProjectItemsService } from './project-items.service.js';
import { ProjectTemplatesService } from './project-templates.service.js';
import { ProjectsService } from './projects.service.js';

/**
 * `/projects`. Guards are the coarse gate (the permission must be held at SOME scope, deny by default);
 * the services then check the exact scope of the stored project (workspace > department > project).
 * Unknown ids, other organizations' ids and invisible projects are all 404.
 */
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly items: ProjectItemsService,
  ) {}

  @Get()
  @RequireAnyScope('project.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(projectListQuery)) q: ProjectListQuery) {
    return this.projects.list(actor, q);
  }

  @Post()
  @RequireAnyScope('project.create')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createProject)) body: CreateProjectInput) {
    return this.projects.create(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('project.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.projects.get(actor, id);
  }

  @Patch(':id')
  @RequireAnyScope('project.update')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateProject)) body: UpdateProjectInput,
  ) {
    return this.projects.update(actor, id, body);
  }

  /** Hides the project and everything in it from everyone (the audit trail keeps it). */
  @Delete(':id')
  @HttpCode(204)
  @RequireAnyScope('project.archive')
  remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    return this.projects.remove(actor, id);
  }

  /** Lifecycle: the permission depends on the move (archive/restore, deliver, other), checked by the service. */
  @Post(':id/transitions')
  @HttpCode(200)
  @RequireAnyScope('project.update', 'project.archive', 'project.deliver')
  transition(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(transitionProject)) body: TransitionProjectInput,
  ) {
    return this.projects.transition(actor, id, body);
  }

  // members
  @Get(':id/members')
  @RequireAnyScope('project.read')
  members(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.items.listMembers(actor, id);
  }

  @Post(':id/members')
  @RequireAnyScope('project.manage_members')
  addMember(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(addProjectMember)) body: AddProjectMemberInput,
  ) {
    return this.items.addMember(actor, id, body);
  }

  @Patch(':id/members/:membershipId')
  @RequireAnyScope('project.manage_members')
  updateMember(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('membershipId', UuidPipe) membershipId: string,
    @Body(new ZodPipe(updateProjectMember)) body: UpdateProjectMemberInput,
  ) {
    return this.items.updateMember(actor, id, membershipId, body);
  }

  @Delete(':id/members/:membershipId')
  @HttpCode(204)
  @RequireAnyScope('project.manage_members')
  removeMember(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('membershipId', UuidPipe) membershipId: string,
  ): Promise<void> {
    return this.items.removeMember(actor, id, membershipId);
  }

  // phases
  @Post(':id/phases')
  @RequireAnyScope('project.update')
  createPhase(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createPhase)) body: CreatePhaseInput,
  ) {
    return this.items.createPhase(actor, id, body);
  }

  @Patch(':id/phases/:phaseId')
  @RequireAnyScope('project.update')
  updatePhase(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('phaseId', UuidPipe) phaseId: string,
    @Body(new ZodPipe(updatePhase)) body: UpdatePhaseInput,
  ) {
    return this.items.updatePhase(actor, id, phaseId, body);
  }

  @Delete(':id/phases/:phaseId')
  @HttpCode(204)
  @RequireAnyScope('project.update')
  deletePhase(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('phaseId', UuidPipe) phaseId: string,
  ): Promise<void> {
    return this.items.deletePhase(actor, id, phaseId);
  }

  // milestones
  @Post(':id/milestones')
  @RequireAnyScope('project.update')
  createMilestone(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createMilestone)) body: CreateMilestoneInput,
  ) {
    return this.items.createMilestone(actor, id, body);
  }

  @Patch(':id/milestones/:milestoneId')
  @RequireAnyScope('project.update')
  updateMilestone(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('milestoneId', UuidPipe) milestoneId: string,
    @Body(new ZodPipe(updateMilestone)) body: UpdateMilestoneInput,
  ) {
    return this.items.updateMilestone(actor, id, milestoneId, body);
  }

  @Delete(':id/milestones/:milestoneId')
  @HttpCode(204)
  @RequireAnyScope('project.update')
  deleteMilestone(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('milestoneId', UuidPipe) milestoneId: string,
  ): Promise<void> {
    return this.items.deleteMilestone(actor, id, milestoneId);
  }

  // deliverables
  @Post(':id/deliverables')
  @RequireAnyScope('project.update')
  createDeliverable(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createDeliverable)) body: CreateDeliverableInput,
  ) {
    return this.items.createDeliverable(actor, id, body);
  }

  @Patch(':id/deliverables/:deliverableId')
  @RequireAnyScope('project.update')
  updateDeliverable(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('deliverableId', UuidPipe) deliverableId: string,
    @Body(new ZodPipe(updateDeliverable)) body: UpdateDeliverableInput,
  ) {
    return this.items.updateDeliverable(actor, id, deliverableId, body);
  }

  @Delete(':id/deliverables/:deliverableId')
  @HttpCode(204)
  @RequireAnyScope('project.update')
  deleteDeliverable(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('deliverableId', UuidPipe) deliverableId: string,
  ): Promise<void> {
    return this.items.deleteDeliverable(actor, id, deliverableId);
  }
}

@Controller('project-templates')
export class ProjectTemplatesController {
  constructor(private readonly templates: ProjectTemplatesService) {}

  @Get()
  @RequireAnyScope('project.create')
  async list(@CurrentActor() actor: Actor) {
    return { items: await this.templates.list(actor) };
  }

  @Post()
  @RequireAnyScope('project.create')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createProjectTemplate)) body: CreateProjectTemplateInput,
  ) {
    return this.templates.create(actor, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAnyScope('project.create')
  remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    return this.templates.remove(actor, id);
  }
}
