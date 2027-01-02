import { commentListQuery, mentionCandidatesQuery, updateComment } from '@plan/validation';
import { CommentsService } from '../../comments/comments.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const commentId = idParam('Comment id (use list_comments to find it)');

/** Comments on tasks and projects. (Writing a new one is `add_comment` in core.) */
export const COMMENTS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_comments',
    module: 'comments',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /comments',
    description:
      'List the comments on a task or project (resourceType "task" or "project", resourceId uuid), oldest first. Cursor paging.',
    input: routeInput({}, commentListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], commentListQuery);
      return svc(CommentsService).list(actor, rest);
    },
  }),
  tool({
    name: 'list_mention_candidates',
    module: 'comments',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /comments/mention-candidates',
    description:
      'The people who can be mentioned in a comment on a task or project (resourceType, resourceId), filtered by name with q.',
    input: routeInput({}, mentionCandidatesQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], mentionCandidatesQuery);
      return svc(CommentsService).mentionCandidates(actor, rest);
    },
  }),
  tool({
    name: 'get_comment',
    module: 'comments',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /comments/:id',
    description: 'Read one comment with its author, body and version.',
    input: routeInput({ id: commentId }),
    run: (actor, args) => svc(CommentsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_comment_history',
    module: 'comments',
    kind: 'read',
    sensitive: false,
    permission: 'project.read',
    route: 'GET /comments/:id/history',
    description: 'The earlier versions of an edited or deleted comment.',
    input: routeInput({ id: commentId }),
    run: (actor, args) => svc(CommentsService).history(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_comment',
    module: 'comments',
    kind: 'write',
    sensitive: false,
    permission: 'project.read',
    route: 'PATCH /comments/:id',
    description:
      'Edit your comment: the new body (a rich-text doc like add_comment) and expectedVersion from get_comment.',
    input: routeInput({ id: commentId }, updateComment),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateComment);
      return svc(CommentsService).update(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'delete_comment',
    module: 'comments',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'project.read',
    route: 'DELETE /comments/:id',
    description:
      'Delete a comment (yours, or as a moderator). Its text is removed but kept in the history.',
    input: routeInput({ id: commentId }),
    run: async (actor, args) => {
      const id = args.id.toLowerCase();
      await svc(CommentsService).remove(actor, id);
      return { deleted: true, id };
    },
  }),
];
