import { createSavedViewBody, updateSavedViewBody } from '../../saved-views/saved-views.schemas.js';
import { SavedViewsService } from '../../saved-views/saved-views.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (uuid; use list_projects or search to find it)');

/** Saved task views of a project. Deleting a view is a hard delete (excluded). */
export const SAVED_VIEWS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_saved_views',
    module: 'saved-views',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/saved-views',
    description:
      "List the saved task views of a project: the user's own and the shared ones, with their filters.",
    input: routeInput({ projectId }),
    run: (actor, args) => svc(SavedViewsService).list(actor, args.projectId.toLowerCase()),
  }),
  tool({
    name: 'create_saved_view',
    module: 'saved-views',
    kind: 'write',
    sensitive: false,
    permission: 'task.read',
    route: 'POST /projects/:projectId/saved-views',
    description:
      'Save a task view of a project: a name, kind (list, board, calendar), task filters and whether it is shared with the project.',
    input: routeInput({ projectId }, createSavedViewBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['projectId'], createSavedViewBody);
      return svc(SavedViewsService).create(actor, params.projectId!, rest);
    },
  }),
  tool({
    name: 'update_saved_view',
    module: 'saved-views',
    kind: 'write',
    sensitive: false,
    permission: 'task.read',
    route: 'PATCH /saved-views/:id',
    description:
      'Change a saved task view (name, kind, filters, shared). Pass expectedVersion from list_saved_views.',
    input: routeInput(
      { id: idParam('Saved view id (uuid; use list_saved_views)') },
      updateSavedViewBody,
    ),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateSavedViewBody);
      return svc(SavedViewsService).update(actor, params.id!, rest);
    },
  }),
];
