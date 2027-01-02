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
} from '@plan/validation';
import { ProjectItemsService } from '../../projects/project-items.service.js';
import { ProjectTemplatesService } from '../../projects/project-templates.service.js';
import { ProjectsService } from '../../projects/projects.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Project id');

/** Projects: list, read, create, edit, lifecycle, members, phases, milestones, deliverables, templates. */
export const PROJECTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_projects',
    module: 'projects',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /projects',
    description:
      'List the projects the user can see (archived ones only with status "all"), with filters and cursor paging. For the ones you are a member of use list_my_projects.',
    input: routeInput({}, projectListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], projectListQuery);
      return svc(ProjectsService).list(actor, rest);
    },
  }),
  tool({
    name: 'create_project',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.create',
    route: 'POST /projects',
    description:
      'Create a project. Needs a title, a unique short code, ownerMembershipId (whoami gives your own), startDate and targetDate (YYYY-MM-DD); optional templateId from list_project_templates.',
    input: routeInput({}, createProject),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createProject);
      return svc(ProjectsService).create(actor, rest);
    },
  }),
  tool({
    name: 'get_project',
    module: 'projects',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /projects/:id',
    description:
      'Read one project by id: status, owner, dates, phases, milestones, deliverables and version (needed as expectedVersion by update_project).',
    input: routeInput({ id }),
    run: (actor, args) => svc(ProjectsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_project',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'PATCH /projects/:id',
    description:
      'Edit a project (title, owner, dates YYYY-MM-DD, department, client reference, scope, budget with currency...). Only the project owner, its managers and organization owners may. Pass expectedVersion from get_project.',
    input: routeInput({ id }, updateProject),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateProject);
      return svc(ProjectsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'transition_project',
    module: 'projects',
    kind: 'write',
    sensitive: true,
    approval: (args) => args.to === 'archived',
    permission: 'project.update',
    alsoAccepts: ['project.archive', 'project.deliver'],
    route: 'POST /projects/:id/transitions',
    description:
      'Change the lifecycle status of a project (activate, hold, deliver, close, archive, restore). Pass expectedVersion from get_project. Archiving hides it and cancels the approvals waiting on it. Delivering a project with a procedure needs every gate approved and every required stage finished.',
    input: routeInput({ id }, transitionProject),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], transitionProject);
      return svc(ProjectsService).transition(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'delete_project',
    module: 'projects',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'project.archive',
    route: 'DELETE /projects/:id',
    description:
      'Delete a project (its owner, its managers and organization owners only): it disappears for everyone with its tasks and files, and cannot be brought back from Plane. To hide it and keep a way back, archive it with transition_project.',
    input: routeInput({ id }),
    run: async (actor, args) => {
      await svc(ProjectsService).remove(actor, args.id.toLowerCase());
      return { deleted: true };
    },
  }),
  tool({
    name: 'list_project_members',
    module: 'projects',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /projects/:id/members',
    description: 'List the members of a project with their project role.',
    input: routeInput({ id }),
    run: (actor, args) => svc(ProjectItemsService).listMembers(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'add_project_member',
    module: 'projects',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_members',
    route: 'POST /projects/:id/members',
    description: 'Add an organization member to a project with a project role.',
    input: routeInput({ id }, addProjectMember),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], addProjectMember);
      return svc(ProjectItemsService).addMember(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_project_member',
    module: 'projects',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_members',
    route: 'PATCH /projects/:id/members/:membershipId',
    description: "Change a project member's project role.",
    input: routeInput({ id, membershipId: idParam('Membership id') }, updateProjectMember),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'membershipId'], updateProjectMember);
      return svc(ProjectItemsService).updateMember(actor, params.id!, params.membershipId!, rest);
    },
  }),
  tool({
    name: 'remove_project_member',
    module: 'projects',
    kind: 'write',
    sensitive: true,
    permission: 'project.manage_members',
    route: 'DELETE /projects/:id/members/:membershipId',
    description:
      'Remove a member from a project (they keep their organization membership and their history).',
    input: routeInput({ id, membershipId: idParam('Membership id') }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id', 'membershipId']);
      await svc(ProjectItemsService).removeMember(actor, params.id!, params.membershipId!);
      return { removed: true };
    },
  }),
  tool({
    name: 'create_phase',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'POST /projects/:id/phases',
    description: 'Add a phase to a project.',
    input: routeInput({ id }, createPhase),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createPhase);
      return svc(ProjectItemsService).createPhase(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_phase',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'PATCH /projects/:id/phases/:phaseId',
    description: 'Rename or reorder a phase of a project.',
    input: routeInput({ id, phaseId: idParam('Phase id') }, updatePhase),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'phaseId'], updatePhase);
      return svc(ProjectItemsService).updatePhase(actor, params.id!, params.phaseId!, rest);
    },
  }),
  tool({
    name: 'create_milestone',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'POST /projects/:id/milestones',
    description: 'Add a milestone (name and due date) to a project.',
    input: routeInput({ id }, createMilestone),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createMilestone);
      return svc(ProjectItemsService).createMilestone(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_milestone',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'PATCH /projects/:id/milestones/:milestoneId',
    description: 'Edit a milestone of a project (name, due date, reached).',
    input: routeInput({ id, milestoneId: idParam('Milestone id') }, updateMilestone),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'milestoneId'], updateMilestone);
      return svc(ProjectItemsService).updateMilestone(actor, params.id!, params.milestoneId!, rest);
    },
  }),
  tool({
    name: 'create_deliverable',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'POST /projects/:id/deliverables',
    description: 'Add a deliverable to a project.',
    input: routeInput({ id }, createDeliverable),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], createDeliverable);
      return svc(ProjectItemsService).createDeliverable(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_deliverable',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'PATCH /projects/:id/deliverables/:deliverableId',
    description: 'Edit a deliverable of a project (name, status, due date).',
    input: routeInput({ id, deliverableId: idParam('Deliverable id') }, updateDeliverable),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'deliverableId'], updateDeliverable);
      return svc(ProjectItemsService).updateDeliverable(
        actor,
        params.id!,
        params.deliverableId!,
        rest,
      );
    },
  }),
  tool({
    name: 'list_project_templates',
    module: 'projects',
    kind: 'read',
    sensitive: false,
    permission: 'project.create',
    route: 'GET /project-templates',
    description: 'List the project templates that can be used when creating a project.',
    input: routeInput({}),
    run: async (actor) => ({ items: await svc(ProjectTemplatesService).list(actor) }),
  }),
  tool({
    name: 'create_project_template',
    module: 'projects',
    kind: 'write',
    sensitive: false,
    permission: 'project.create',
    route: 'POST /project-templates',
    description: 'Save a project template (phases, milestones, deliverables) for later projects.',
    input: routeInput({}, createProjectTemplate),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createProjectTemplate);
      return svc(ProjectTemplatesService).create(actor, rest);
    },
  }),
];
