import 'reflect-metadata';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { withSystem } from '@plan/database';
import { PERMISSIONS } from '@plan/permissions';
import type { UserHandle } from '@plan/testing';
import { FEATURE_FLAG_KEYS } from '@plan/types';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { RATE_LIMIT_STORE } from '../../common/security/rate-limit.config.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { TOOL_REGISTRY } from '../agent-tools/registry.js';
import { parseToolArgs } from '../agent-tools/tool-input.js';
import type { ToolDef } from '../agent-tools/tool.types.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { toMcpTool } from './mcp.controller.js';

// M5: conformance of EVERY registry tool over MCP, generated from the registry (a new tool is covered automatically),
// through the official SDK client against the real app:
//  - its inputSchema is valid JSON Schema (draft 2020-12),
//  - it is listed for a member holding every permission, and NOT callable (FORBIDDEN, nothing changes) for a member
//    holding none,
//  - a sensitive tool answers confirmation_required on its first call, a protected one approval_required,
//  - a read tool without required arguments succeeds; a read tool called with generated arguments (seeded fixture ids
//    where the argument names one) never fails with a server error,
//  - a call with empty arguments that the schema rejects answers a VALIDATION error, never a server error.
// The per-user tool-call limit (60/min) is lifted for the `mcp:calls:` buckets of this test's app only.

let h: OrgAccessHarness;
let base: string;
let orgId: string;
let all: UserHandle;
let none: UserHandle;
const fixtures: Record<string, string> = {};

const KNOWN_CODES =
  /^(FORBIDDEN|NOT_FOUND|VALIDATION|CONFLICT|FEATURE_DISABLED|RATE_LIMITED|UNAVAILABLE): /;

/**
 * Hand-written argument parts where the generator cannot satisfy a refinement (money strings, hashes, e-mail pipes,
 * "at least one" rules). Merged over the generated sample.
 */
const OVERRIDES: Record<string, Record<string, unknown>> = {
  apply_ai_proposal: { payloadHash: 'a'.repeat(64), payload: {} },
  create_budget_line: { planned: '100.00' },
  log_budget_expense: { amount: '10.00' },
  invite_member: { email: 'invitee@example.com' },
  update_feature_flags: { flags: { automation: true } },
  get_social_metrics: { accountId: '00000000-0000-4000-8000-0000000000aa' },
};
/** Tools whose flat schema accepts `{}` but whose route rule rejects it (e.g. "accountId or postIds"). */
const EMPTY_IS_INVALID = new Set(['get_social_metrics']);

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  base = (await h.app.getUrl()).replace('[::1]', '127.0.0.1');

  const store = h.app.get<RateLimitStore>(RATE_LIMIT_STORE);
  const hit = store.hit.bind(store);
  store.hit = (key, limit, windowMs) =>
    key.startsWith('mcp:calls:')
      ? Promise.resolve({ allowed: true, retryAfterSeconds: 0 })
      : hit(key, limit, windowMs);

  const o = await h.freshOrg('Conformance');
  orgId = o.org.id;
  await h.factories.role(orgId, { key: 'conf_all', name: 'All', permissions: PERMISSIONS });
  await h.factories.role(orgId, { key: 'conf_none', name: 'None', permissions: [] });
  const allMember = await o.addMember('conf_all', { label: 'Conformance all' });
  all = allMember.user;
  none = (await o.addMember('conf_none', { label: 'Conformance none' })).user;
  await withSystem(
    (tx) =>
      tx.tenantFeatureFlag.createMany({
        data: FEATURE_FLAG_KEYS.map((key) => ({ organizationId: orgId, key, enabled: true })),
      }),
    { db: h.systemDb, context: { orgId } },
  );
  h.app.get(FeatureFlagsService).invalidate();

  const api = h.api.as(o.owner.user, orgId);
  const project = await api.post<{ id: string }>('projects', {
    title: 'Conformance project',
    code: 'MCPCF1',
    ownerMembershipId: allMember.membership.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    currency: 'EGP',
    budget: '1000.00',
  });
  expect(project.status, project.text).toBe(201);
  const task = await api.post<{ id: string }>(`projects/${project.body.id}/tasks`, {
    title: 'Conformance task',
  });
  expect(task.status, task.text).toBe(201);
  Object.assign(fixtures, {
    projectId: project.body.id,
    taskId: task.body.id,
    organizationId: orgId,
    orgId,
    membershipId: allMember.membership.id,
    userId: all.id,
  });
}, 240_000);

afterAll(async () => {
  await h?.close();
});

async function connect(user: UserHandle): Promise<Client> {
  const token = await h.issuer.mint({ sub: user.sub, email: user.email });
  const client = new Client({ name: 'plan-conformance', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/api/v1/mcp/${orgId}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

type Outcome =
  | { kind: 'ok'; data: unknown }
  | { kind: 'error'; text: string }
  | { kind: 'thrown'; text: string };

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Outcome> {
  try {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { type: string; text: string }[];
    };
    const text = r.content[0]?.text ?? '';
    if (r.isError) return { kind: 'error', text };
    return { kind: 'ok', data: JSON.parse(text) };
  } catch (error) {
    return { kind: 'thrown', text: String(error) };
  }
}

// --- argument samples generated from the JSON Schema ----------------------------------------------------------------

type Json = {
  type?: string | string[];
  properties?: Record<string, Json>;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Json[];
  oneOf?: Json[];
  allOf?: Json[];
  items?: Json;
  minItems?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  format?: string;
  pattern?: string;
  default?: unknown;
};

const FAKE_ID = '00000000-0000-4000-8000-0000000000aa';
const STRING_CANDIDATES = [
  '2026-12-01T10:00',
  'x',
  'abc',
  'ABC1',
  'MCP001',
  '2026-12-01',
  '#336699',
  'a-b',
  'a_b',
  '1',
];

function sampleString(s: Json, key: string, useFixtures: boolean): string {
  if (s.format === 'uuid' || /id$/i.test(key) || s.pattern?.includes('[0-9a-f]{8}'))
    return (useFixtures && fixtures[key]) || FAKE_ID;
  if (s.format === 'date' || /date$|^(from|to)$/i.test(key)) return '2026-12-01';
  if (s.format === 'date-time' || /At$/.test(key)) return '2026-12-01T10:00:00.000Z';
  if (s.format === 'email') return 'someone@example.com';
  if (s.format === 'uri' || /url$/i.test(key)) return 'https://example.com/x';
  if (s.pattern) {
    try {
      const re = new RegExp(s.pattern);
      const hit = STRING_CANDIDATES.find((c) => re.test(c));
      if (hit) return hit;
    } catch {
      // not a JavaScript regular expression: fall through
    }
  }
  const len = Math.min(Math.max(s.minLength ?? 1, 3), s.maxLength ?? 3);
  return 'xyz'.repeat(Math.ceil(len / 3)).slice(0, Math.max(len, s.minLength ?? 1));
}

/** A minimal value for a schema: required properties only, the first enum value, the first non-null alternative. */
function sample(s: Json, key: string, useFixtures: boolean): unknown {
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum[0];
  if (s.default !== undefined) return s.default;
  const alt = s.anyOf ?? s.oneOf;
  if (alt?.length) return sample(alt.find((a) => a.type !== 'null') ?? alt[0]!, key, useFixtures);
  if (s.allOf?.length) return sample(Object.assign({}, ...s.allOf) as Json, key, useFixtures);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  switch (type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const k of s.required ?? []) out[k] = sample(s.properties?.[k] ?? {}, k, useFixtures);
      return out;
    }
    case 'array':
      return Array.from({ length: s.minItems ?? 0 }, () => sample(s.items ?? {}, key, useFixtures));
    case 'integer':
    case 'number': {
      const min = s.minimum ?? (s.exclusiveMinimum !== undefined ? s.exclusiveMinimum + 1 : 1);
      return Math.min(Math.max(min, 1), s.maximum ?? Number.MAX_SAFE_INTEGER);
    }
    case 'boolean':
      return false;
    default:
      return sampleString(s, key, useFixtures);
  }
}

const jsonSchema = (def: ToolDef): Json =>
  z.toJSONSchema(def.input, { io: 'input', unrepresentable: 'any' }) as Json;

/** Arguments the tool's own schema accepts, or undefined when the generator cannot build them (refinements). */
function validArgs(def: ToolDef, useFixtures: boolean): Record<string, unknown> | undefined {
  const args = {
    ...(sample(jsonSchema(def), '', useFixtures) as Record<string, unknown>),
    ...OVERRIDES[def.name],
  };
  return parseToolArgs(def.input, args).success ? args : undefined;
}

const acceptsEmpty = (def: ToolDef): boolean =>
  !EMPTY_IS_INVALID.has(def.name) && parseToolArgs(def.input, {}).success;

const report = (problems: string[]): string =>
  `${problems.length} problem(s):\n${problems.join('\n')}`;

async function tableCounts(): Promise<Record<string, number>> {
  return withSystem(
    async (tx) => ({
      projects: await tx.project.count(),
      tasks: await tx.task.count(),
      roles: await tx.role.count(),
      memberships: await tx.membership.count(),
      tokens: await tx.mcpToken.count(),
    }),
    { db: h.systemDb, context: { orgId } },
  );
}

// --- the suite --------------------------------------------------------------------------------------------------------

describe('MCP conformance of every registry tool', () => {
  it('the registry is large and names are unique', () => {
    expect(TOOL_REGISTRY.length).toBeGreaterThan(300);
    expect(new Set(TOOL_REGISTRY.map((t) => t.name)).size).toBe(TOOL_REGISTRY.length);
  });

  it('every inputSchema (registry and tools/list) is valid JSON Schema draft 2020-12', async () => {
    const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
    const problems: string[] = [];
    const check = (tool: Pick<Tool, 'name' | 'inputSchema'>): void => {
      const schema = {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        ...tool.inputSchema,
      };
      if (tool.inputSchema.type !== 'object') problems.push(`${tool.name}: type is not "object"`);
      if (!ajv.validateSchema(schema)) problems.push(`${tool.name}: ${ajv.errorsText(ajv.errors)}`);
      else
        try {
          ajv.compile(schema);
        } catch (error) {
          problems.push(`${tool.name}: does not compile: ${String(error)}`);
        }
    };
    for (const def of TOOL_REGISTRY) check(toMcpTool(def));
    const client = await connect(all);
    const listed = (await client.listTools()).tools;
    for (const tool of listed) check(tool);
    await client.close();
    expect(problems, report(problems)).toEqual([]);
  });

  it('a member holding every permission sees every tool; a member holding none only the unpermissioned ones', async () => {
    const full = await connect(all);
    const empty = await connect(none);
    const fullNames = new Set((await full.listTools()).tools.map((t) => t.name));
    const emptyNames = new Set((await empty.listTools()).tools.map((t) => t.name));
    const problems: string[] = [];
    for (const def of TOOL_REGISTRY) {
      if (!fullNames.has(def.name))
        problems.push(`${def.name}: not listed for the all-permissions role`);
      if (def.permission !== null && emptyNames.has(def.name))
        problems.push(`${def.name}: listed for a member without ${def.permission}`);
      if (def.permission === null && !emptyNames.has(def.name))
        problems.push(`${def.name}: has no permission but is hidden from a member without any`);
    }
    await full.close();
    await empty.close();
    expect(problems, report(problems)).toEqual([]);
  });

  it('a member without the permission gets FORBIDDEN from every permissioned tool and nothing changes', async () => {
    const client = await connect(none);
    const before = await tableCounts();
    const problems: string[] = [];
    let forbidden = 0;
    let unsampled = 0;
    for (const def of TOOL_REGISTRY.filter((t) => t.permission !== null)) {
      const args = validArgs(def, true);
      const r = await call(client, def.name, args ?? {});
      if (r.kind === 'error' && r.text.startsWith('FORBIDDEN: ')) forbidden++;
      else if (!args && r.kind === 'error' && r.text.startsWith('VALIDATION: ')) unsampled++;
      else
        problems.push(
          `${def.name}: ${r.kind} ${r.kind === 'ok' ? JSON.stringify(r.data).slice(0, 200) : r.text}`,
        );
    }
    await client.close();
    expect(await tableCounts()).toEqual(before);
    console.info(
      `[mcp-conformance] FORBIDDEN: ${forbidden}, no valid sample (VALIDATION): ${unsampled}`,
    );
    expect(problems, report(problems)).toEqual([]);
    expect(forbidden).toBeGreaterThan(TOOL_REGISTRY.length * 0.7);
  }, 300_000);

  it('every sensitive tool answers confirmation_required or approval_required on its first call (and nothing changes)', async () => {
    const client = await connect(all);
    const before = await tableCounts();
    const problems: string[] = [];
    let confirmed = 0;
    const sensitive = TOOL_REGISTRY.filter((t) => t.sensitive);
    for (const def of sensitive) {
      const args = validArgs(def, false);
      const r = await call(client, def.name, args ?? {});
      if (!args) {
        if (!(r.kind === 'error' && r.text.startsWith('VALIDATION: ')))
          problems.push(
            `${def.name} (no valid sample): ${r.kind} ${r.kind === 'ok' ? '' : r.text}`,
          );
        else problems.push(`${def.name}: the generator could not build valid arguments: ${r.text}`);
        continue;
      }
      const data =
        r.kind === 'ok' ? (r.data as { status?: string; confirmation?: unknown }) : undefined;
      const asked =
        def.approval === 'web'
          ? data?.status === 'approval_required' && !('confirmation' in data)
          : data?.status === 'confirmation_required' && typeof data.confirmation === 'string';
      if (asked) confirmed++;
      else
        problems.push(
          `${def.name}: ${r.kind} ${r.kind === 'ok' ? JSON.stringify(r.data).slice(0, 200) : r.text}`,
        );
    }
    await client.close();
    expect(await tableCounts()).toEqual(before);
    console.info(
      `[mcp-conformance] sensitive: ${confirmed}/${sensitive.length} confirmation_required`,
    );
    expect(problems, report(problems)).toEqual([]);
  }, 300_000);

  it('every read tool without required arguments succeeds', async () => {
    const client = await connect(all);
    const problems: string[] = [];
    const reads = TOOL_REGISTRY.filter((t) => t.kind === 'read' && acceptsEmpty(t));
    for (const def of reads) {
      const r = await call(client, def.name, {});
      if (r.kind !== 'ok') problems.push(`${def.name}: ${r.text}`);
    }
    await client.close();
    console.info(`[mcp-conformance] read tools without required arguments: ${reads.length}`);
    expect(problems, report(problems)).toEqual([]);
  }, 300_000);

  it('every read tool called with generated arguments (seeded ids) answers a result or a typed error, never a server error', async () => {
    const client = await connect(all);
    const problems: string[] = [];
    const counts = { ok: 0, typed: 0, unsampled: 0 };
    for (const def of TOOL_REGISTRY.filter((t) => t.kind === 'read' && !acceptsEmpty(t))) {
      const args = validArgs(def, true);
      if (!args) {
        counts.unsampled++;
        continue;
      }
      const r = await call(client, def.name, args);
      if (r.kind === 'ok') counts.ok++;
      else if (r.kind === 'error' && KNOWN_CODES.test(r.text)) counts.typed++;
      else problems.push(`${def.name} ${JSON.stringify(args)}: ${r.kind} ${r.text}`);
    }
    await client.close();
    console.info(`[mcp-conformance] reads with generated arguments: ${JSON.stringify(counts)}`);
    expect(problems, report(problems)).toEqual([]);
  }, 300_000);

  it('every tool that requires arguments answers VALIDATION to an empty call (never a server error)', async () => {
    const client = await connect(all);
    const before = await tableCounts();
    const problems: string[] = [];
    const strict = TOOL_REGISTRY.filter((t) => !acceptsEmpty(t));
    for (const def of strict) {
      const r = await call(client, def.name, {});
      if (!(r.kind === 'error' && r.text.startsWith('VALIDATION: ')))
        problems.push(
          `${def.name}: ${r.kind} ${r.kind === 'ok' ? JSON.stringify(r.data).slice(0, 200) : r.text}`,
        );
    }
    await client.close();
    expect(await tableCounts()).toEqual(before);
    console.info(`[mcp-conformance] empty-argument VALIDATION: ${strict.length}`);
    expect(problems, report(problems)).toEqual([]);
  }, 300_000);
});
