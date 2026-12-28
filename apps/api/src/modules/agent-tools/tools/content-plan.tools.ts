import {
  commitPlanImportBody,
  convertPlanIdeaBody,
  createPlanIdeaBody,
  createPlanImportBody,
  createPlanPostBody,
  oneOsSendBody,
  planIdeaQuery,
  planImportMappingQuery,
  planPostQuery,
  planVersionBody,
  stagePlanRowsBody,
  updatePlanIdeaBody,
  updatePlanPostBody,
} from '@plan/validation';
import {
  OneOsService,
  PlanIdeasService,
  PlanImportsService,
  PlanPostsService,
} from '../../content-plan/index.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const postId = idParam('Content plan post id (use list_content_plan_posts to find it)');
const ideaId = idParam('Content plan idea id (use list_content_plan_ideas to find it)');
const importId = idParam('Import id (returned by start_content_plan_import)');

/** The monthly content plan: posts, idea bank, spreadsheet import and the link to One OS. */
export const CONTENT_PLAN_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_content_plan_posts',
    module: 'content-plan',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content-plan/posts',
    description:
      'The monthly content plan of the marketing team: planned social posts with date, platforms, caption, publish status, rating and numbers, plus totals. Filter by month (YYYY-MM), scope (all, company, or a project id), status, channel, type, late=true or text q. Use this for "the content plan"; list_posts reads the older brand publishing pages.',
    input: routeInput({}, planPostQuery),
    run: (actor, args) =>
      svc(PlanPostsService).list(actor, splitArgs(args, [], planPostQuery).rest),
  }),
  tool({
    name: 'create_content_plan_post',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content-plan/posts',
    description:
      'Add a post to the content plan. Needs plannedDate (YYYY-MM-DD) and, unless status is idea, a heading. channels lists {channel, caption?}; a caption there replaces the shared one on that platform. Leave projectId out for the company plan; product is free text. plannedTime is HH:MM in the organization time zone.',
    input: routeInput({}, createPlanPostBody),
    run: (actor, args) =>
      svc(PlanPostsService).create(actor, splitArgs(args, [], createPlanPostBody).rest),
  }),
  tool({
    name: 'get_content_plan_post',
    module: 'content-plan',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content-plan/posts/:id',
    description:
      'Read one post of the content plan with its platforms, links, numbers and version.',
    input: routeInput({ id: postId }),
    run: (actor, args) => svc(PlanPostsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_content_plan_post',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'PATCH /content-plan/posts/:id',
    description:
      'Change a post of the content plan (expectedVersion from get_content_plan_post). channels replaces the whole list: send every platform that should stay; values you leave out are kept. Mark one platform published with channels[].state=published and its url; status=published marks all of them. rating is 1-5.',
    input: routeInput({ id: postId }, updatePlanPostBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updatePlanPostBody);
      return svc(PlanPostsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'archive_content_plan_post',
    module: 'content-plan',
    kind: 'write',
    sensitive: true,
    permission: 'social.create_content',
    route: 'POST /content-plan/posts/:id/archive',
    description:
      'Delete a post from the content plan. It can be brought back with restore_content_plan_post. Pass expectedVersion.',
    input: routeInput({ id: postId }, planVersionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], planVersionBody);
      return svc(PlanPostsService).archive(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'restore_content_plan_post',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content-plan/posts/:id/restore',
    description:
      'Bring a deleted post back to the content plan. Pass the version returned when it was deleted.',
    input: routeInput({ id: postId }, planVersionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], planVersionBody);
      return svc(PlanPostsService).restore(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_content_plan_ideas',
    module: 'content-plan',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /content-plan/ideas',
    description:
      'List the idea bank of the content plan (open ideas by default; status converted or archived for the others), with text search q.',
    input: routeInput({}, planIdeaQuery),
    run: (actor, args) =>
      svc(PlanIdeasService).list(actor, splitArgs(args, [], planIdeaQuery).rest),
  }),
  tool({
    name: 'create_content_plan_idea',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content-plan/ideas',
    description:
      'Save an idea without a date in the idea bank of the content plan: title, optional details, channels, projectId or product.',
    input: routeInput({}, createPlanIdeaBody),
    run: (actor, args) =>
      svc(PlanIdeasService).create(actor, splitArgs(args, [], createPlanIdeaBody).rest),
  }),
  tool({
    name: 'update_content_plan_idea',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'PATCH /content-plan/ideas/:id',
    description:
      'Edit an open idea of the content plan. Pass expectedVersion from list_content_plan_ideas.',
    input: routeInput({ id: ideaId }, updatePlanIdeaBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updatePlanIdeaBody);
      return svc(PlanIdeasService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'archive_content_plan_idea',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content-plan/ideas/:id/archive',
    description: 'Put away an idea that will not be used. Pass expectedVersion.',
    input: routeInput({ id: ideaId }, planVersionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], planVersionBody);
      return svc(PlanIdeasService).archive(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'convert_content_plan_idea',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content-plan/ideas/:id/convert',
    description:
      'Turn an idea into a post of the content plan on plannedDate (YYYY-MM-DD). Its details become the caption. An idea can be used once. Pass expectedVersion.',
    input: routeInput({ id: ideaId }, convertPlanIdeaBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], convertPlanIdeaBody);
      return svc(PlanIdeasService).convert(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'get_content_plan_import_mapping',
    module: 'content-plan',
    kind: 'read',
    sensitive: false,
    permission: 'social.create_content',
    route: 'GET /content-plan/imports/last-mapping',
    description:
      'The column mapping used last time for a spreadsheet with the same headers (signature = the headers, lower case, joined with |), or null.',
    input: routeInput({}, planImportMappingQuery),
    run: (actor, args) =>
      svc(PlanImportsService).lastMapping(
        actor,
        splitArgs(args, [], planImportMappingQuery).rest.signature,
      ),
  }),
  tool({
    name: 'start_content_plan_import',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'POST /content-plan/imports',
    description:
      'Step 1 of importing many posts from a spreadsheet: open an import. Nothing enters the plan until commit_content_plan_import. For a few posts use create_content_plan_post instead.',
    input: routeInput({}, createPlanImportBody),
    run: (actor, args) =>
      svc(PlanImportsService).start(actor, splitArgs(args, [], createPlanImportBody).rest),
  }),
  tool({
    name: 'stage_content_plan_import_rows',
    module: 'content-plan',
    kind: 'write',
    sensitive: false,
    permission: 'social.create_content',
    route: 'PUT /content-plan/imports/:id/rows',
    description:
      'Step 2: add up to 100 rows per call (1000 per import). data uses the field names of create_content_plan_post plus rating; postId only for rows that update an existing post. Sending a rowNo again replaces that row.',
    input: routeInput({ id: importId }, stagePlanRowsBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], stagePlanRowsBody);
      return svc(PlanImportsService).stage(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'preview_content_plan_import',
    module: 'content-plan',
    kind: 'read',
    sensitive: false,
    permission: 'social.create_content',
    route: 'GET /content-plan/imports/:id/preview',
    description:
      'Step 3: check every row: errors, warnings, duplicates and the suggested action (insert, update, skip). Show the result to the user before step 4.',
    input: routeInput({ id: importId }),
    run: (actor, args) => svc(PlanImportsService).preview(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'commit_content_plan_import',
    module: 'content-plan',
    kind: 'write',
    sensitive: true,
    permission: 'social.create_content',
    route: 'POST /content-plan/imports/:id/commit',
    description:
      'Step 4: write the import into the plan. decisions lists {rowNo, action}; a row without a decision, or with an error, stays out. Runs once; undo_content_plan_import takes it back.',
    input: routeInput({ id: importId }, commitPlanImportBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], commitPlanImportBody);
      return svc(PlanImportsService).commit(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'undo_content_plan_import',
    module: 'content-plan',
    kind: 'write',
    sensitive: true,
    permission: 'social.create_content',
    route: 'POST /content-plan/imports/:id/undo',
    description:
      'Take a whole import back: new posts are removed and updated ones get their old values. Posts changed since the import are left alone and listed in kept.',
    input: routeInput({ id: importId }),
    run: (actor, args) => svc(PlanImportsService).undo(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_content_plan_import',
    module: 'content-plan',
    kind: 'read',
    sensitive: false,
    permission: 'social.create_content',
    route: 'GET /content-plan/imports/:id',
    description: 'State and counts of an import, and the rows that did not go in with the reason.',
    input: routeInput({ id: importId }),
    run: (actor, args) => svc(PlanImportsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_one_os_connection',
    module: 'content-plan',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    alsoAccepts: ['integration.manage'],
    route: 'GET /content-plan/one-os',
    description:
      'Is One OS (the tool that publishes the posts of the content plan) connected, when was it last read, and may this person send posts. An admin connects it in Admin > Integrations.',
    input: routeInput({}),
    run: (actor) => svc(OneOsService).status(actor),
  }),
  tool({
    name: 'send_content_plan_posts_to_one_os',
    module: 'content-plan',
    kind: 'write',
    sensitive: true,
    permission: 'social.create_content',
    route: 'POST /content-plan/one-os/send',
    description:
      'Send posts with status ready to One OS, which publishes them at their time; also sends the changes of posts already there. Up to 20 ids per call. Each post has its own result: tell the user which did not go and why. Sending twice makes no second post.',
    input: routeInput({}, oneOsSendBody),
    run: (actor, args) => svc(OneOsService).send(actor, splitArgs(args, [], oneOsSendBody).rest),
  }),
  tool({
    name: 'take_content_plan_post_back',
    module: 'content-plan',
    kind: 'write',
    sensitive: true,
    permission: 'social.create_content',
    route: 'POST /content-plan/posts/:id/take-back',
    description:
      'Take a post out of One OS before it is published; it stays in the content plan with status ready. Pass expectedVersion.',
    input: routeInput({ id: postId }, planVersionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], planVersionBody);
      return svc(OneOsService).takeBack(actor, params.id!, rest);
    },
  }),
];
