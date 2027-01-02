import {
  addStagesBody,
  credentialBody,
  credentialPatch,
  decideGate,
  environmentBody,
  environmentPatch,
  linkOutput,
  profileItemBody,
  profileItemPatch,
  recommendBody,
  reopenStage,
  roleDefaultsBody,
  starterPlanRequest,
  suggestStagesBody,
  tailoringRequest,
} from '@plan/validation';
import { z } from 'zod';
import { ExtraStagesService } from '../../procedures/extra-stages.service.js';
import { ProfileService } from '../../procedures/profile.service.js';
import { RecommendService } from '../../procedures/recommend.service.js';
import { RolesService } from '../../procedures/roles.service.js';
import { StagesService } from '../../procedures/stages.service.js';
import { StarterService } from '../../procedures/starter.service.js';
import { TailoringService } from '../../procedures/tailoring.service.js';
import { TemplatesService } from '../../procedures/templates.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

// Same local schemas as the controllers (`procedures.controller.ts`, `project-procedure.controller.ts`).
const draftBody = z.object({ definition: z.unknown() });
const recommendInput = recommendBody.extend({ locale: z.enum(['en', 'ar']).default('en') });

const templateId = idParam('Procedure template id (use list_procedure_templates to find it)');
const projectId = idParam('Project id (use search or list_my_projects to find it)');
const envId = idParam('Environment id (use list_project_environments to find it)');
const itemId = idParam('Profile item id (use get_project_profile: items with source "manual")');
const credId = idParam('Test account (credential) id (use list_project_environments)');
/** Stage codes and output / criterion keys are case-sensitive: they are passed on as given (not lower-cased). */
const stageCode = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)
  .describe('Stage code, as shown by get_project_procedure');
const gateCode = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)
  .describe('Gate code (G1, G2, G3), as shown by get_project_procedure');
/** `decideGate` as one object: the route's own schema then asks for the reason when sending back. */
const gateInput = z.object({
  decision: z.enum(['approve', 'send_back']),
  reason: z.string().max(1000).optional().describe('Required when sending back'),
});
const itemKey = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/)
  .describe('Criterion or output key, as shown by get_project_procedure');

/** Delivery procedures: the template library, default roles, a project's stages and gates, and its profile. */
export const PROCEDURES_TOOLS: readonly ToolDef[] = [
  // -- template library ----------------------------------------------------------------------------------------------
  tool({
    name: 'recommend_procedure_templates',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project.create',
    route: 'POST /procedure-templates/recommend',
    description:
      'Rank the delivery procedure templates for a project brief (at least 20 characters; locale "en" or "ar"). The recommendation is stored for audit. Use before creating a procedure project.',
    input: routeInput({}, recommendInput),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], recommendInput);
      return svc(RecommendService).recommend(actor, rest.brief, rest.locale);
    },
  }),
  tool({
    name: 'list_procedure_templates',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    gate: 'org',
    route: 'GET /procedure-templates',
    description:
      'List the delivery procedure templates of the organization (built-in and custom copies).',
    input: routeInput({}),
    run: (actor) => svc(TemplatesService).list(actor),
  }),
  tool({
    name: 'get_procedure_template',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    gate: 'org',
    route: 'GET /procedure-templates/:id',
    description: 'Read one procedure template with its stages, gates, outputs and draft.',
    input: routeInput({ id: templateId }),
    run: (actor, args) => svc(TemplatesService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'copy_procedure_template',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'procedure.manage',
    gate: 'org',
    route: 'POST /procedure-templates/:id/copy',
    description: 'Make an editable custom copy of a procedure template (organization setting).',
    input: routeInput({ id: templateId }),
    run: (actor, args) => svc(TemplatesService).copy(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'save_procedure_template_draft',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'procedure.manage',
    gate: 'org',
    route: 'PUT /procedure-templates/:id/draft',
    description:
      'Save the draft definition of a custom procedure template (the full definition object, as read with get_procedure_template). Publish it with publish_procedure_template.',
    input: routeInput({ id: templateId }, draftBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], draftBody);
      return svc(TemplatesService).saveDraft(actor, params.id!, rest.definition);
    },
  }),
  tool({
    name: 'publish_procedure_template',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'procedure.manage',
    gate: 'org',
    route: 'POST /procedure-templates/:id/publish',
    description: 'Publish the saved draft of a custom procedure template as its new version.',
    input: routeInput({ id: templateId }),
    run: (actor, args) => svc(TemplatesService).publish(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_procedure_roles',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    gate: 'org',
    route: 'GET /organization/procedure-roles',
    description:
      'The default person or team for each procedure role of the organization (checklist = who owns the pre-launch checklist, C1). A project without its own project owner role uses the person who creates it.',
    input: routeInput({}),
    run: (actor) => svc(RolesService).getDefaults(actor),
  }),
  tool({
    name: 'set_procedure_roles',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'procedure.manage',
    gate: 'org',
    route: 'PUT /organization/procedure-roles',
    description:
      'Set the default person or team for the procedure roles: roles is a list of { role, membershipId or teamId } (uuids, not both).',
    input: routeInput({}, roleDefaultsBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], roleDefaultsBody);
      return svc(RolesService).setDefaults(actor, rest.roles);
    },
  }),
  // -- a project's procedure -----------------------------------------------------------------------------------------
  tool({
    name: 'get_project_procedure',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    route: 'GET /projects/:id/procedure',
    description:
      'Read the delivery procedure of a project: its stages with codes, gate criteria, outputs and owners. Use it to find stage codes and keys.',
    input: routeInput({ id: projectId }),
    run: (actor, args) => svc(StagesService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_project_procedure_progress',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    route: 'GET /projects/:id/procedure/progress',
    description: 'The calculated progress and status line of a procedure project.',
    input: routeInput({ id: projectId }),
    run: (actor, args) => svc(StagesService).progress(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'request_procedure_tailoring',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'procedure.read',
    route: 'POST /projects/:id/procedure/tailoring',
    description:
      'Ask to merge stages of a procedure project (actions: [{ kind "merge", from, to }] stage codes) with a reason; applied when its change request is approved.',
    input: routeInput({ id: projectId }, tailoringRequest),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], tailoringRequest);
      return svc(TailoringService).request(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'prepare_project_plan',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project.update',
    route: 'POST /projects/:id/procedure/starter-plan',
    description:
      'Add the suggested starting plan to a procedure project: tasks for stages that have none, and risks, sprints and milestones when the project has none. Existing records are never changed.',
    input: routeInput({ id: projectId }, starterPlanRequest),
    run: (actor, args) => {
      const { rest } = splitArgs(args, ['id'], starterPlanRequest);
      return svc(StarterService).apply(actor, args.id.toLowerCase(), rest);
    },
  }),
  tool({
    name: 'suggest_procedure_stages',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    route: 'POST /projects/:id/procedure/stage-suggestions',
    description:
      'Suggest extra stages this project needs, from its details (AI, or rules when AI is off). Changes nothing: show them to the user, then add the ones they pick with add_procedure_stages. For whoever manages the project.',
    input: routeInput({ id: projectId }, suggestStagesBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, ['id'], suggestStagesBody);
      return svc(ExtraStagesService).suggest(actor, args.id.toLowerCase(), rest);
    },
  }),
  tool({
    name: 'add_procedure_stages',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'procedure.read',
    route: 'POST /projects/:id/procedure/stages',
    description:
      "Add the project's own stages to its procedure, each after an existing stage (afterCode), with criteria, outputs and tasks. Stages get codes X1, X2... For whoever manages the project; only add stages the user agreed to.",
    input: routeInput({ id: projectId }, addStagesBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, ['id'], addStagesBody);
      return svc(ExtraStagesService).add(actor, args.id.toLowerCase(), rest);
    },
  }),
  tool({
    name: 'start_procedure_stage',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_stage.update',
    route: 'POST /projects/:id/procedure/stages/:code/start',
    description: 'Start a stage of a procedure project (stage code from get_project_procedure).',
    input: routeInput({ id: projectId, code: stageCode }),
    run: (actor, args) => svc(StagesService).start(actor, args.id.toLowerCase(), args.code),
  }),
  tool({
    name: 'check_stage_criterion',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_stage.update',
    route: 'POST /projects/:id/procedure/stages/:code/criteria/:key/check',
    description:
      'Tick a gate criterion of a stage as met (stage code and criterion key from get_project_procedure).',
    input: routeInput({ id: projectId, code: stageCode, key: itemKey }),
    run: (actor, args) =>
      svc(StagesService).setCriterion(actor, args.id.toLowerCase(), args.code, args.key, true),
  }),
  tool({
    name: 'uncheck_stage_criterion',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_stage.update',
    route: 'POST /projects/:id/procedure/stages/:code/criteria/:key/uncheck',
    description:
      'Untick a gate criterion of a stage (stage code and criterion key from get_project_procedure).',
    input: routeInput({ id: projectId, code: stageCode, key: itemKey }),
    run: (actor, args) =>
      svc(StagesService).setCriterion(actor, args.id.toLowerCase(), args.code, args.key, false),
  }),
  tool({
    name: 'link_stage_output',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_stage.update',
    route: 'PUT /projects/:id/procedure/stages/:code/outputs/:key/link',
    description:
      'Attach the evidence for a stage output: link is { linkKind "url", url (https) } or { linkKind "knowledge", knowledgePageId } or { linkKind "file", fileId }.',
    input: routeInput({
      id: projectId,
      code: stageCode,
      key: itemKey,
      link: linkOutput.describe('What the output points to'),
    }),
    run: (actor, args) =>
      svc(StagesService).linkOutput(
        actor,
        args.id.toLowerCase(),
        args.code,
        args.key,
        // Already validated once by the tool input (same schema): no second parse.
        args.link,
      ),
  }),
  tool({
    name: 'unlink_stage_output',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_stage.update',
    route: 'DELETE /projects/:id/procedure/stages/:code/outputs/:key/link',
    description: 'Remove the link of a stage output (the output itself stays, empty).',
    input: routeInput({ id: projectId, code: stageCode, key: itemKey }),
    run: (actor, args) =>
      svc(StagesService).unlinkOutput(actor, args.id.toLowerCase(), args.code, args.key),
  }),
  tool({
    name: 'complete_procedure_stage',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_stage.update',
    route: 'POST /projects/:id/procedure/stages/:code/complete',
    description:
      'Complete a stage once its gate criteria are met and its required outputs are linked.',
    input: routeInput({ id: projectId, code: stageCode }),
    run: (actor, args) => svc(StagesService).complete(actor, args.id.toLowerCase(), args.code),
  }),
  tool({
    name: 'reopen_procedure_stage',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'procedure.read',
    route: 'POST /projects/:id/procedure/stages/:code/reopen',
    description:
      'Reopen a completed stage of a procedure project, with a reason (kept in the history).',
    input: routeInput({ id: projectId, code: stageCode }, reopenStage),
    run: (actor, args) => {
      const { rest } = splitArgs(args, ['id', 'code'], reopenStage);
      return svc(StagesService).reopen(actor, args.id.toLowerCase(), args.code, rest.reason);
    },
  }),
  tool({
    name: 'decide_procedure_gate',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'procedure.read',
    route: 'POST /projects/:id/procedure/gates/:code/decision',
    description:
      'Approve a gate (G1..G3) of a project or send it back with a reason, while it waits for approval (status "pending" in get_project_procedure). For the project owner, its managers, organization owners and the approvers of the gate, but never for whoever completed a stage of its phase (SELF_APPROVAL: somebody else decides). Approving opens the next stages; sending back returns the last finished stage of the phase to in progress.',
    input: routeInput({ id: projectId, code: gateCode }, gateInput),
    run: (actor, args) => {
      const { rest } = splitArgs(args, ['id', 'code'], decideGate);
      return svc(StagesService).decideGate(actor, args.id.toLowerCase(), args.code, rest);
    },
  }),
  // -- project profile -----------------------------------------------------------------------------------------------
  tool({
    name: 'get_project_profile',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    route: 'GET /projects/:id/profile',
    description:
      'Read the profile of a project: its environments (without secrets) and the sections structure, logic, environments (links) and marketing. Items come from linked stage outputs (source "stage") or were added by a person (source "manual").',
    input: routeInput({ id: projectId }),
    run: (actor, args) => svc(ProfileService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'add_profile_item',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_profile.manage',
    route: 'POST /projects/:id/profile/items',
    description:
      'Add something by hand to a section of the project profile: section (structure, logic, environments, marketing), title, and optionally an https url or the fileId of a project file (not both), and notes.',
    input: routeInput({ id: projectId }, profileItemBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], profileItemBody);
      return svc(ProfileService).createItem(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_profile_item',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_profile.manage',
    route: 'PATCH /projects/:id/profile/items/:itemId',
    description:
      'Edit an item somebody added by hand to the project profile (section, title, url or fileId, notes). Items that come from stages are changed on the stage.',
    input: routeInput({ id: projectId, itemId }, profileItemPatch),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'itemId'], profileItemPatch);
      return svc(ProfileService).updateItem(actor, params.id!, params.itemId!, rest);
    },
  }),
  tool({
    name: 'remove_profile_item',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'project_profile.manage',
    route: 'DELETE /projects/:id/profile/items/:itemId',
    description:
      'Remove an item somebody added by hand to the project profile. The linked file itself stays in the project.',
    input: routeInput({ id: projectId, itemId }),
    run: async (actor, args) => {
      const { params } = splitArgs(args, ['id', 'itemId']);
      await svc(ProfileService).deleteItem(actor, params.id!, params.itemId!);
      return { deleted: true };
    },
  }),
  tool({
    name: 'list_project_environments',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'procedure.read',
    route: 'GET /projects/:id/environments',
    description:
      'List the environments of a project (staging, production, demo...) with their test accounts, secrets hidden.',
    input: routeInput({ id: projectId }),
    run: async (actor, args) => ({
      items: await svc(ProfileService).listEnvironments(actor, args.id.toLowerCase()),
    }),
  }),
  tool({
    name: 'create_project_environment',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_profile.manage',
    route: 'POST /projects/:id/environments',
    description:
      'Add an environment to a project: kind (staging, production, demo, docs, other), label, https url, optional requiresLogin, notes and position.',
    input: routeInput({ id: projectId }, environmentBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], environmentBody);
      return svc(ProfileService).createEnvironment(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'update_project_environment',
    module: 'procedures',
    kind: 'write',
    sensitive: false,
    permission: 'project_profile.manage',
    route: 'PATCH /projects/:id/environments/:envId',
    description:
      'Edit an environment of a project (kind, label, https url, requiresLogin, notes, position).',
    input: routeInput({ id: projectId, envId }, environmentPatch),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'envId'], environmentPatch);
      return svc(ProfileService).updateEnvironment(actor, params.id!, params.envId!, rest);
    },
  }),
  tool({
    name: 'create_environment_credential',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'project_profile.manage',
    route: 'POST /projects/:id/environments/:envId/credentials',
    description:
      'Store a test account on a project environment: label, username and secret (stored encrypted, shown only through reveal).',
    input: routeInput({ id: projectId, envId }, credentialBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'envId'], credentialBody);
      return svc(ProfileService).createCredential(actor, params.id!, params.envId!, rest);
    },
  }),
  tool({
    name: 'update_environment_credential',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'project_profile.manage',
    route: 'PATCH /projects/:id/environments/:envId/credentials/:credId',
    description: 'Edit a test account of a project environment (label, username and/or secret).',
    input: routeInput({ id: projectId, envId, credId }, credentialPatch),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id', 'envId', 'credId'], credentialPatch);
      return svc(ProfileService).updateCredential(
        actor,
        params.id!,
        params.envId!,
        params.credId!,
        rest,
      );
    },
  }),
  tool({
    name: 'reveal_environment_credential',
    module: 'procedures',
    kind: 'write',
    sensitive: true,
    permission: 'project_secret.reveal',
    route: 'POST /projects/:id/environments/:envId/credentials/:credId/reveal',
    description:
      'Show the secret (password) of a test account. Project members only; every reveal is audited. Use only when the user asks for it.',
    input: routeInput({ id: projectId, envId, credId }),
    run: (actor, args) => {
      const { params } = splitArgs(args, ['id', 'envId', 'credId']);
      return svc(ProfileService).reveal(actor, params.id!, params.envId!, params.credId!);
    },
  }),
];
