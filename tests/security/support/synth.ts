import { randomUUID } from 'node:crypto';
import type { JsonSchema, Operation } from '../inventory/openapi.js';
import { DEFAULT_RESOURCE_TYPE, RESOURCE_TYPE_FOR, uuidFieldTable } from '../ledger/fields.js';

/**
 * Builds a request body / query from the operation's JSON schema (the zod schema the controller validates with):
 * every required field gets a plausible value, and EVERY UUID field (required or not, at any depth reachable through
 * objects and arrays) gets the id of an Org A row of the table `ledger/fields.ts` names. `idFor` resolves a table to
 * an id; `unknown` collects UUID fields without a mapping (the inventory test fails on them).
 */
export interface SynthContext {
  opKey: string;
  idFor(table: string): string;
  unknown?: Set<string>;
}

const isUuid = (s: JsonSchema): boolean =>
  s.format === 'uuid' || (typeof s.pattern === 'string' && s.pattern.includes('[0-9a-fA-F]{8}-'));

const types = (s: JsonSchema): string[] =>
  Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];

/** First alternative that is not `null`. */
function pick(s: JsonSchema): JsonSchema {
  const alts = s.anyOf ?? s.oneOf;
  if (alts)
    return pick(alts.find((a) => !types(a).includes('null') || types(a).length > 1) ?? alts[0]!);
  if (s.allOf?.length) return Object.assign({}, ...s.allOf.map(pick)) as JsonSchema;
  return s;
}

/** Does `s` (or anything below it) contain a UUID field? */
export function hasUuid(s: JsonSchema | undefined, depth = 0): boolean {
  if (!s || depth > 6) return false;
  const p = pick(s);
  if (isUuid(p)) return true;
  if (p.items && hasUuid(p.items, depth + 1)) return true;
  return Object.values(p.properties ?? {}).some((v) => hasUuid(v, depth + 1));
}

const STRING_CANDIDATES = [
  'secprobe',
  'SEC1',
  'sec_probe',
  'sec.probe',
  '2026-06-02',
  '2026-06-02T10:00',
  '2026-06-02T10:00:00Z',
  '10:00',
  '100.00',
  'EGP',
  'UTC',
  'en',
  '1',
];

function stringFor(s: JsonSchema, field: string): string {
  if (s.format === 'date') return '2026-06-02';
  if (s.format === 'date-time') return '2026-06-02T10:00:00Z';
  if (s.format === 'uri' || s.format === 'url') return 'https://example.com/security-probe';
  if (s.format === 'email' || /email/i.test(field)) return 'security-probe@example.com';
  if (/timezone|timeZone/.test(field)) return 'UTC';
  if (/date$|Date$|^from$|^to$/.test(field)) return '2026-06-02';
  if (s.pattern) {
    let re: RegExp | undefined;
    try {
      re = new RegExp(s.pattern);
    } catch {
      re = undefined;
    }
    const hit = re && STRING_CANDIDATES.find((c) => re!.test(c));
    if (hit) return hit;
  }
  const min = s.minLength ?? 0;
  const base = 'security-probe';
  const value = base.length >= min ? base : base.padEnd(min, 'x');
  return s.maxLength !== undefined ? value.slice(0, Math.max(s.maxLength, 1)) : value;
}

function value(
  raw: JsonSchema,
  field: string,
  ctx: SynthContext,
  required: boolean,
  depth: number,
): unknown {
  const s = pick(raw);
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum.find((e) => e !== null) ?? s.enum[0];
  if (isUuid(s)) {
    const table = uuidFieldTable(ctx.opKey, field);
    if (!table) {
      ctx.unknown?.add(`${ctx.opKey}#${field}`);
      return randomUUID();
    }
    return ctx.idFor(table);
  }
  const t = types(s);
  if (t.includes('object') || s.properties) return object(s, ctx, depth + 1);
  if (t.includes('array')) {
    const item = s.items ?? {};
    const n = Math.max(s.minItems ?? 0, required || hasUuid(item) ? 1 : 0);
    return Array.from({ length: n }, () => value(item, field, ctx, true, depth + 1));
  }
  if (t.includes('integer') || t.includes('number')) {
    const min = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 1);
    return Math.min(Math.max(min, 1), s.maximum ?? Number.MAX_SAFE_INTEGER);
  }
  if (t.includes('boolean')) return false;
  if (t.includes('string')) {
    if (field === 'resourceType') return RESOURCE_TYPE_FOR[ctx.opKey] ?? DEFAULT_RESOURCE_TYPE;
    return stringFor(s, field);
  }
  return {};
}

function object(s: JsonSchema, ctx: SynthContext, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (depth > 6) return out;
  const required = new Set(s.required ?? []);
  for (const [k, v] of Object.entries(s.properties ?? {})) {
    const req = required.has(k);
    if (!req && !hasUuid(v)) continue;
    out[k] = value(v, k, ctx, req, depth);
  }
  return out;
}

export function synthBody(op: Operation, ctx: SynthContext): unknown {
  if (!op.body) return undefined;
  const s = pick(op.body);
  return s.properties ? object(s, ctx, 0) : value(s, 'body', ctx, true, 0);
}

export function synthQuery(op: Operation, ctx: SynthContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of op.query) {
    if (!q.required && !hasUuid(q.schema)) continue;
    const v = value(q.schema, q.name, ctx, q.required, 0);
    out[q.name] = Array.isArray(v) ? v.join(',') : String(v);
  }
  return out;
}
