import { z } from 'zod';
import { auditLogQuery } from '../../audit/audit.schemas.js';
import { AuditService } from '../../audit/audit.service.js';
import { splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/**
 * Flat input of `auditLogQuery`. Its `from`/`to` TRANSFORM a string into a Date, so they stay plain strings here:
 * the runner parses the input first and `splitArgs` parses again with the controller's schema.
 */
const auditInput = z.object({
  ...auditLogQuery.shape,
  from: z
    .string()
    .optional()
    .describe('Oldest time, ISO-8601 (e.g. 2026-01-31 or 2026-01-31T08:00:00Z)'),
  to: z.string().optional().describe('Newest time, ISO-8601'),
});

/** The audit log: read-only. The CSV export streams a file and needs a fresh MFA step-up (excluded). */
export const AUDIT_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_audit_logs',
    module: 'audit',
    kind: 'read',
    sensitive: false,
    permission: 'audit.read',
    gate: 'org',
    route: 'GET /audit-logs',
    description:
      'Search the audit log (who did what, when), newest first: filter by operation (e.g. task.create), actor user uuid, resource type/id and a from/to time; cursor paging.',
    input: auditInput,
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], auditLogQuery);
      return svc(AuditService).list(actor, rest);
    },
  }),
];
