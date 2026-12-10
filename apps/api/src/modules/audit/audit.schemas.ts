import { z } from 'zod';

export const AUDIT_MAX_LIMIT = 200;
export const AUDIT_DEFAULT_LIMIT = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = z
  .string()
  .regex(UUID, 'must be a UUID')
  .transform((v) => v.toLowerCase());
const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'must be an ISO-8601 date/time')
  .transform((v) => new Date(v));

/**
 * Query of `GET /audit-logs`. Unknown parameters are rejected (strict) so a misspelled filter can
 * never silently return the unfiltered log.
 */
export const auditLogQuery = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(AUDIT_MAX_LIMIT).default(AUDIT_DEFAULT_LIMIT),
    cursor: text(512).optional(),
    operation: text(100).optional(),
    actorUserId: uuid.optional(),
    resourceType: text(100).optional(),
    resourceId: uuid.optional(),
    from: instant.optional(),
    to: instant.optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '`from` must not be after `to`',
    path: ['from'],
  });

export type AuditLogQuery = z.output<typeof auditLogQuery>;

export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface AuditLogDto {
  id: string;
  operation: string;
  resourceType: string;
  resourceId: string | null;
  resourceRevision: number | null;
  actorUserId: string | null;
  summary: unknown;
  organizationId: string;
  correlationId: string | null;
  createdAt: string;
  outcome: AuditOutcome;
}

export interface AuditPage {
  items: AuditLogDto[];
  nextCursor: string | null;
}

export const REDACTED = '[redacted]';

/** Keys whose values must never leave the server, whatever a writer put into a summary. */
const SENSITIVE_KEY =
  /token|secret|password|passwd|authorization|credential|api[-_]?key|private[-_]?key|seal|cookie|signature|^totp$|^otp$/i;
const MAX_DEPTH = 8;

/**
 * Defence in depth: audit writers are told never to store secrets, but this endpoint is the last
 * barrier. Any property whose NAME looks sensitive is replaced, at any depth.
 */
export function redactSummary(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactSummary(v, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactSummary(v, depth + 1);
    }
    return out;
  }
  return value;
}
