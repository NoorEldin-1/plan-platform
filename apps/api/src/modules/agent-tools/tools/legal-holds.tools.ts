import { z } from 'zod';
import {
  listHoldsQuery,
  placeHoldBody,
  releaseHoldBody,
} from '../../legal-holds/legal-holds.schemas.js';
import { LegalHoldsService } from '../../legal-holds/legal-holds.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/**
 * Flat input for `placeHoldBody` (a discriminated union, which has no object shape to merge): `splitArgs` then
 * validates it with the controller's own union schema.
 */
const placeHoldInput = z.object({
  scope: z.enum(['project', 'user']).describe('What the hold covers: one project or one user'),
  projectId: z.uuid().optional().describe('Project id (uuid) when scope is project'),
  userId: z.uuid().optional().describe('User id (uuid) when scope is user'),
  reason: z.string().trim().min(1).max(1000),
});

/** Legal holds: they block deletion and retention purge of a project's or a user's data. */
export const LEGAL_HOLDS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_legal_holds',
    module: 'legal-holds',
    kind: 'read',
    sensitive: false,
    permission: 'legal_hold.manage',
    gate: 'org',
    route: 'GET /legal-holds',
    description: 'List legal holds by status (active by default, released or all).',
    input: routeInput({}, listHoldsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listHoldsQuery);
      return svc(LegalHoldsService).list(actor, rest);
    },
  }),
  tool({
    name: 'place_legal_hold',
    module: 'legal-holds',
    kind: 'write',
    sensitive: true,
    permission: 'legal_hold.manage',
    gate: 'org',
    route: 'POST /legal-holds',
    description:
      "Place a legal hold so a project's (scope project + projectId) or a user's (scope user + userId) data cannot be deleted or purged. A reason is required.",
    input: placeHoldInput,
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], placeHoldBody);
      return svc(LegalHoldsService).place(actor, rest);
    },
  }),
  tool({
    name: 'release_legal_hold',
    module: 'legal-holds',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'legal_hold.manage',
    gate: 'org',
    route: 'POST /legal-holds/:id/release',
    description:
      'Release a legal hold (deletion and purge rules apply again). Needs a reason and expectedVersion from list_legal_holds.',
    input: routeInput(
      { id: idParam('Legal hold id (uuid; use list_legal_holds)') },
      releaseHoldBody,
    ),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], releaseHoldBody);
      return svc(LegalHoldsService).release(actor, params.id!, rest);
    },
  }),
];
