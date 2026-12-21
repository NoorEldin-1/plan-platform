import { activityQuery, uuid } from '@plan/validation';
import { z } from 'zod';
import { ActivityService } from '../../activity/activity.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

// Same local schema as `activity.controller.ts`.
const resourceActivityQuery = activityQuery.extend({
  resourceType: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  resourceId: uuid,
});

/** Activity feeds: what happened on a project or on one thing. */
export const ACTIVITY_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_project_activity',
    module: 'activity',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /projects/:id/activity',
    description:
      'What happened recently in a project (changes, comments, transitions), newest first. Cursor paging.',
    input: routeInput(
      { id: idParam('Project id (use search or list_my_projects to find it)') },
      activityQuery,
    ),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], activityQuery);
      return svc(ActivityService).forProject(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_activity',
    module: 'activity',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /activity',
    description:
      'What happened recently on one thing (resourceType e.g. "task", resourceId uuid), newest first. Cursor paging.',
    input: routeInput({}, resourceActivityQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], resourceActivityQuery);
      return svc(ActivityService).forResource(actor, rest.resourceType, rest.resourceId, rest);
    },
  }),
];
