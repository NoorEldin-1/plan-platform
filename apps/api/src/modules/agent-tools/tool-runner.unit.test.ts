import 'reflect-metadata';
import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import type { PrismaClient } from '@plan/database';
import type { Principal } from '@plan/permissions';
import { BUILTIN_FEATURE_FLAG_DEFAULTS, type FeatureFlagKey } from '@plan/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadMfaConfig } from '../../common/security/mfa.js';
import type { Actor } from '../organizations/actor.js';
import type { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { routeInput, svc, tool } from './tool-input.js';
import { TOOL_RESULT_MAX_BYTES, ToolRunner, toolFeature, trimResult } from './tool-runner.js';
import type { ToolContext, ToolDef } from './tool.types.js';

const denied = vi.hoisted(() => vi.fn());
vi.mock('../organizations/audit.js', async (orig) => ({
  ...(await orig<typeof import('../organizations/audit.js')>()),
  recordDenied: denied,
}));

const ORG = '00000000-0000-4000-8000-000000000001';
const ID = '00000000-0000-4000-8000-0000000000aa';

class Thing {
  get = vi.fn<(actor: Actor, id: string) => Promise<unknown>>();
}
const thing = new Thing();

const principal = (permissions: string[], participantOnly: string[] = []): Principal => ({
  userId: 'u1',
  organizationId: ORG,
  membershipId: 'm1',
  status: 'active',
  membershipType: 'internal',
  grants: [
    { role: { key: 'r', permissions, participantOnly }, scopeType: 'department', scopeId: 'd1' },
  ],
});
const actor = (p: Principal): Actor => ({
  userId: 'u1',
  organizationId: ORG,
  membershipId: 'm1',
  principal: p,
});
const CTX: ToolContext = { channel: 'mcp', clientName: 'claude-ai' };

const TOOLS: ToolDef[] = [
  tool({
    name: 'get_thing',
    module: 'things',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /things/:id',
    description: 'Read a thing.',
    input: routeInput({ id: z.uuid() }),
    run: (a, args) => svc(Thing).get(a, args.id),
  }),
  tool({
    name: 'edit_task_thing',
    module: 'things',
    kind: 'write',
    sensitive: false,
    permission: 'task.update',
    alsoAccepts: ['task.assign'],
    gate: 'task',
    route: 'PATCH /things/:id',
    description: 'Edit.',
    input: routeInput({ id: z.uuid() }),
    run: (a, args) => svc(Thing).get(a, args.id),
  }),
  tool({
    name: 'procedure_thing',
    module: 'procedures',
    kind: 'read',
    sensitive: false,
    permission: 'task.read',
    route: 'GET /projects/:projectId/procedure',
    description: 'Flagged.',
    input: routeInput({}),
    run: async () => ({ ok: 1 }),
  }),
  tool({
    name: 'grant_thing',
    module: 'things',
    kind: 'write',
    sensitive: true,
    permission: 'role.grant',
    route: 'POST /things/:id/grants',
    description: 'Privileged.',
    input: routeInput({}),
    run: async () => ({ granted: true }),
  }),
];

class TestRunner extends ToolRunner {
  protected override registry = TOOLS;
}

let flags: Record<FeatureFlagKey, boolean>;
let runner: ToolRunner;
/** The same tools with MFA_ENFORCEMENT=enforce. */
let strict: ToolRunner;
beforeEach(() => {
  denied.mockReset();
  thing.get.mockReset();
  flags = { ...BUILTIN_FEATURE_FLAG_DEFAULTS };
  const flagService = {
    resolve: async () => ({ ...flags }),
    isEnabled: async (_org: string, key: FeatureFlagKey) => flags[key],
  } as unknown as FeatureFlagsService;
  const moduleRef = { get: () => thing } as unknown as ModuleRef;
  const make = (env: Record<string, string>) => {
    const r = new TestRunner({} as PrismaClient, flagService, moduleRef, loadMfaConfig(env));
    r.onModuleInit();
    return r;
  };
  runner = make({});
  strict = make({ MFA_ENFORCEMENT: 'enforce' });
});

describe('MFA step-up', () => {
  it('privileged tool requires MFA when enforcement is on', async () => {
    const admin = actor(principal(['role.grant', 'task.read']));
    expect(await strict.run(admin, 'grant_thing', {}, CTX)).toMatchObject({
      ok: false,
      code: 'MFA_REQUIRED',
    });
    expect(denied.mock.calls[0]?.[2]).toMatchObject({
      summary: { tool: 'grant_thing', code: 'MFA_REQUIRED' },
    });
    expect(await strict.run(admin, 'grant_thing', {}, { ...CTX, mfa: true })).toMatchObject({
      ok: true,
    });
    // Reading is never stepped up, and nothing is while enforcement is off.
    thing.get.mockResolvedValue({ id: ID });
    expect(await strict.run(admin, 'get_thing', { id: ID }, CTX)).toMatchObject({ ok: true });
    expect(await runner.run(admin, 'grant_thing', {}, CTX)).toMatchObject({ ok: true });
  });

  it('whoever may not use the tool learns nothing about MFA', async () => {
    expect(await strict.run(actor(principal(['task.read'])), 'grant_thing', {}, CTX)).toMatchObject(
      { code: 'FORBIDDEN' },
    );
  });
});

describe('ToolRunner.run', () => {
  it('validates the input with the tool schema: VALIDATION, the service is not called', async () => {
    const r = await runner.run(actor(principal(['task.read'])), 'get_thing', { id: 'nope' }, CTX);
    expect(r).toMatchObject({ ok: false, code: 'VALIDATION' });
    expect(thing.get).not.toHaveBeenCalled();
  });

  it('unknown tool: NOT_FOUND', async () => {
    const r = await runner.run(actor(principal(['task.read'])), 'nope', {}, CTX);
    expect(r).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('missing permission: FORBIDDEN, the denial is audited with the channel, the service is not called', async () => {
    const r = await runner.run(actor(principal(['project.read'])), 'get_thing', { id: ID }, CTX);
    expect(r).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(thing.get).not.toHaveBeenCalled();
    expect(denied).toHaveBeenCalledTimes(1);
    expect(denied.mock.calls[0]?.[1]).toMatchObject({ channel: 'mcp', clientName: 'claude-ai' });
    expect(denied.mock.calls[0]?.[2]).toMatchObject({
      operation: 'tool.call',
      summary: { tool: 'get_thing' },
    });
  });

  it('task gate: a participant-only grant passes, any accepted permission passes', async () => {
    thing.get.mockResolvedValue({ id: ID });
    const participant = principal([], ['task.update']);
    expect(await runner.run(actor(participant), 'edit_task_thing', { id: ID }, CTX)).toMatchObject({
      ok: true,
    });
    expect(
      await runner.run(actor(principal(['task.assign'])), 'edit_task_thing', { id: ID }, CTX),
    ).toMatchObject({ ok: true });
  });

  it('feature flag off: FEATURE_DISABLED', async () => {
    flags.procedures = false;
    const r = await runner.run(actor(principal(['task.read'])), 'procedure_thing', {}, CTX);
    expect(r).toMatchObject({ ok: false, code: 'FEATURE_DISABLED' });
  });

  it('passes the actor with the channel to the service', async () => {
    thing.get.mockResolvedValue({ id: ID });
    await runner.run(actor(principal(['task.read'])), 'get_thing', { id: ID }, CTX);
    expect(thing.get.mock.calls[0]?.[0]).toMatchObject({ channel: 'mcp', clientName: 'claude-ai' });
  });

  it('maps service errors: 404 NOT_FOUND, 409 CONFLICT, 422 VALIDATION; other errors are rethrown', async () => {
    const a = actor(principal(['task.read']));
    thing.get.mockRejectedValueOnce(
      new NotFoundException({ code: 'NOT_FOUND', message: 'Task not found' }),
    );
    expect(await runner.run(a, 'get_thing', { id: ID }, CTX)).toEqual({
      ok: false,
      code: 'NOT_FOUND',
      message: 'Task not found',
    });
    thing.get.mockRejectedValueOnce(
      new ConflictException({ code: 'STALE_VERSION', message: 'stale' }),
    );
    expect(await runner.run(a, 'get_thing', { id: ID }, CTX)).toMatchObject({ code: 'CONFLICT' });
    thing.get.mockRejectedValueOnce(
      new UnprocessableEntityException({ code: 'VALIDATION_FAILED', message: 'bad' }),
    );
    expect(await runner.run(a, 'get_thing', { id: ID }, CTX)).toMatchObject({ code: 'VALIDATION' });
    thing.get.mockRejectedValueOnce(
      new ServiceUnavailableException({ code: 'STORAGE_UNAVAILABLE', message: 'no storage' }),
    );
    expect(await runner.run(a, 'get_thing', { id: ID }, CTX)).toMatchObject({
      code: 'UNAVAILABLE',
      message: 'no storage',
    });
    thing.get.mockRejectedValueOnce(new Error('db down'));
    await expect(runner.run(a, 'get_thing', { id: ID }, CTX)).rejects.toThrow('db down');
  });

  it('truncates results above 64 KiB', async () => {
    thing.get.mockResolvedValue({
      items: Array.from({ length: 5000 }, (_, i) => ({ i, pad: 'x'.repeat(40) })),
    });
    const r = await runner.run(actor(principal(['task.read'])), 'get_thing', { id: ID }, CTX);
    expect(r.ok && r.truncated).toBe(true);
    if (r.ok) {
      expect(Buffer.byteLength(JSON.stringify(r.data))).toBeLessThanOrEqual(TOOL_RESULT_MAX_BYTES);
      expect((r.data as { items: unknown[] }).items.length).toBeGreaterThan(100);
    }
  });
});

describe('ToolRunner.list', () => {
  it('filters by flag and permission', async () => {
    flags.procedures = false;
    const names = (await runner.list(actor(principal(['task.read'])), 'mcp')).map((t) => t.name);
    expect(names).toEqual(['get_thing']);
  });
});

describe('helpers', () => {
  it('toolFeature maps a route to its flag whatever the parameter names', () => {
    expect(toolFeature(TOOLS[2]!)).toBe('procedures');
    expect(toolFeature(TOOLS[0]!)).toBeUndefined();
  });

  it('trimResult keeps small results and cuts plain strings', () => {
    expect(trimResult({ a: 1 })).toEqual({ data: { a: 1 }, truncated: false });
    const big = trimResult('y'.repeat(TOOL_RESULT_MAX_BYTES * 2));
    expect(big.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(big.data))).toBeLessThanOrEqual(TOOL_RESULT_MAX_BYTES);
  });
});
