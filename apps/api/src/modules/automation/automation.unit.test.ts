import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadAutomationSecrets } from './automation.config.js';
import { ENGINE_LIMITS, chainVerdict, overRateLimit, retryDelayMs } from './engine/guards.js';
import { ActionError, toStepError } from './engine/sanitize.js';
import { conditionsHold, readPath, resolveTemplate } from './engine/template.js';
import { validateDefinition } from './engine/validator.js';
import type { AutomationAction } from './actions/types.js';
import { chainMarker, readChainMarker, signPayload, verifySignature } from './hmac.js';
import { OutboundError, loadOutboundConfig, sendOutbound } from './outbound/http-client.js';
import { isBlockedAddress, isBlockedHostname, resolveSafeAddress } from './outbound/ssrf.js';
import { webhookRawBody } from '../webhooks/raw-body.js';
import { EventEmitter } from 'node:events';

const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const W3 = '33333333-3333-4333-8333-333333333333';

describe('loop and depth guard', () => {
  it('a workflow triggered by an event its own chain caused is a loop (A -> A, A -> B -> A)', () => {
    expect(chainVerdict({ workflowId: W1, depth: 0, chainWorkflowIds: [] })).toEqual({ ok: true });
    expect(chainVerdict({ workflowId: W1, depth: 1, chainWorkflowIds: [W1] })).toMatchObject({
      ok: false,
      code: 'LOOP_DETECTED',
    });
    expect(chainVerdict({ workflowId: W1, depth: 2, chainWorkflowIds: [W1, W2] })).toMatchObject({
      ok: false,
      code: 'LOOP_DETECTED',
    });
    expect(chainVerdict({ workflowId: W3, depth: 2, chainWorkflowIds: [W1, W2] })).toEqual({
      ok: true,
    });
  });

  it('chains deeper than the limit are refused even without a repeated workflow', () => {
    expect(
      chainVerdict({ workflowId: W3, depth: ENGINE_LIMITS.maxDepth, chainWorkflowIds: [] }).ok,
    ).toBe(true);
    expect(
      chainVerdict({ workflowId: W3, depth: ENGINE_LIMITS.maxDepth + 1, chainWorkflowIds: [] }),
    ).toMatchObject({
      ok: false,
      code: 'DEPTH_EXCEEDED',
    });
  });

  it('volume limit and bounded exponential backoff', () => {
    expect(overRateLimit(ENGINE_LIMITS.maxRunsPerMinute - 1)).toBe(false);
    expect(overRateLimit(ENGINE_LIMITS.maxRunsPerMinute)).toBe(true);
    expect(retryDelayMs(1)).toBe(ENGINE_LIMITS.backoffBaseMs);
    expect(retryDelayMs(2)).toBe(ENGINE_LIMITS.backoffBaseMs * 2);
    expect(retryDelayMs(30)).toBe(ENGINE_LIMITS.backoffMaxMs);
  });
});

describe('HMAC signatures', () => {
  const secret = 'whsec_test';
  const body = Buffer.from('{"a":1}');
  const now = new Date('2026-12-14T10:00:00Z');
  const ts = Math.floor(now.getTime() / 1000);
  const deliveryId = 'd-1';
  const verify = (over: Partial<Parameters<typeof verifySignature>[0]> = {}) =>
    verifySignature({
      secret,
      timestamp: String(ts),
      signature: signPayload(secret, ts, deliveryId, body),
      deliveryId,
      body,
      now,
      ...over,
    });

  it('accepts the exact bytes it signed, within the tolerance', () => {
    expect(signPayload(secret, ts, deliveryId, body)).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(verify()).toBe('ok');
    expect(
      verify({
        timestamp: String(ts - 299),
        signature: signPayload(secret, ts - 299, deliveryId, body),
      }),
    ).toBe('ok');
  });

  it('signs the delivery id: the same request under another delivery id does not verify', () => {
    expect(verify({ deliveryId: 'd-2' })).toBe('mismatch');
  });

  it('refuses another body, another secret, another timestamp, stale or malformed input', () => {
    expect(verify({ body: Buffer.from('{"a":2}') })).toBe('mismatch');
    expect(verify({ secret: 'other' })).toBe('mismatch');
    expect(verify({ timestamp: String(ts + 1) })).toBe('mismatch');
    const old = ts - 301;
    expect(
      verify({ timestamp: String(old), signature: signPayload(secret, old, deliveryId, body) }),
    ).toBe('stale');
    // a stale timestamp under a WRONG signature is a mismatch: only a holder of the secret learns "stale"
    expect(verify({ timestamp: String(old) })).toBe('mismatch');
    expect(verify({ timestamp: undefined })).toBe('malformed');
    expect(verify({ timestamp: 'abc' })).toBe('malformed');
    expect(verify({ signature: 'sha256=00' })).toBe('malformed');
  });
});

describe('loop-prevention marker (X-Plan-Chain)', () => {
  const key = 'k'.repeat(64);
  const org = '11111111-1111-4111-8111-111111111111';
  const corr = `wfr-${'a'.repeat(32)}`;

  it('round-trips only for the organization and key that minted it', () => {
    const m = chainMarker(key, org, corr);
    expect(readChainMarker(key, org, m)).toBe(corr);
    expect(readChainMarker(key, '22222222-2222-4222-8222-222222222222', m)).toBeNull();
    expect(readChainMarker('other', org, m)).toBeNull();
    expect(readChainMarker(key, org, `${m.slice(0, -1)}${m.endsWith('0') ? '1' : '0'}`)).toBeNull();
    expect(readChainMarker(key, org, undefined)).toBeNull();
    expect(readChainMarker(key, org, 'v1.not-a-run.' + '0'.repeat(64))).toBeNull();
  });

  it('the secrets loader derives a stable chain key from the key material', () => {
    const a = loadAutomationSecrets({ NODE_ENV: 'test' })!;
    const b = loadAutomationSecrets({ NODE_ENV: 'test' })!;
    expect(a.chainKey).toMatch(/^[0-9a-f]{64}$/);
    expect(a.chainKey).toBe(b.chainKey);
  });
});

describe('intake cap', () => {
  it('the outbox intake trigger uses ENGINE_LIMITS.maxIntakePerMinute', () => {
    const sql = readFileSync(
      new URL(
        '../../../../../packages/database/prisma/migrations/20261214000100_automation/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );
    expect(sql).toContain(`) >= ${ENGINE_LIMITS.maxIntakePerMinute} THEN`);
  });
});

describe('SSRF guard', () => {
  it('blocks loopback, private, CGNAT, link-local, metadata, multicast, reserved and documentation ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '100.64.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
      '192.0.2.1',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd00:ec2::254',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
      '64:ff9b::a9fe:a9fe',
      '64:ff9b:1::808:808',
      '64:ff9b:1:abcd::1',
      '2001:db8::1',
      '2002:7f00:1::1',
      'not-an-ip',
    ])
      expect(isBlockedAddress(ip), ip).toBe(true);
  });

  it('allows public unicast addresses', () => {
    for (const ip of [
      '93.184.216.34',
      '8.8.8.8',
      '172.32.0.1',
      '2606:4700:4700::1111',
      '::ffff:8.8.8.8',
    ])
      expect(isBlockedAddress(ip), ip).toBe(false);
  });

  it('blocks internal host names and names that resolve to ANY non-public address', async () => {
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('api.localhost')).toBe(true);
    expect(isBlockedHostname('metadata.google.internal')).toBe(true);
    const mixed = () =>
      Promise.resolve([
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ]);
    await expect(resolveSafeAddress('rebind.example', mixed)).rejects.toThrow(/non-public/);
    const ok = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
    await expect(resolveSafeAddress('hooks.example', ok)).resolves.toEqual({
      address: '93.184.216.34',
      family: 4,
    });
    await expect(resolveSafeAddress('[::1]', ok)).rejects.toThrow();
    await expect(resolveSafeAddress('127.0.0.1', ok)).rejects.toThrow();
  });
});

describe('outbound requests', () => {
  let server: Server;
  let port: number;
  let last: { headers: Record<string, unknown>; body: string } | undefined;
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        last = { headers: req.headers, body };
        if (req.url === '/redirect') {
          res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
        } else if (req.url === '/big') {
          res.writeHead(200).end('x'.repeat(100_000));
        } else if (req.url === '/fail') {
          res.writeHead(503).end();
        } else res.writeHead(204).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const local = { ...loadOutboundConfig({ AUTOMATION_OUTBOUND_ALLOW_PRIVATE: '1' }) };
  const send = (path: string, cfg = local) =>
    sendOutbound(cfg, {
      url: `http://127.0.0.1:${port}${path}`,
      secret: 's3cret',
      body: '{"x":1}',
      deliveryId: 'd-1',
      now: new Date(),
    });

  it('the default configuration refuses loopback and plain http', async () => {
    await expect(send('/ok', loadOutboundConfig({}))).rejects.toMatchObject({
      code: 'DESTINATION_BLOCKED',
    });
  });

  it('signs the exact body it sends (receiver can verify)', async () => {
    await expect(send('/ok')).resolves.toEqual({ status: 204 });
    const h = last!.headers;
    expect(
      verifySignature({
        secret: 's3cret',
        timestamp: h['x-plan-timestamp'] as string,
        signature: h['x-plan-signature'] as string,
        deliveryId: h['x-plan-delivery'] as string,
        body: Buffer.from(last!.body),
        now: new Date(),
      }),
    ).toBe('ok');
    expect(h['x-plan-delivery']).toBe('d-1');
  });

  it('never follows redirects, bounds the response size, classifies 5xx as retryable', async () => {
    await expect(send('/redirect')).rejects.toMatchObject({
      code: 'REDIRECT_REFUSED',
      retryable: false,
    });
    await expect(send('/big')).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' });
    await expect(send('/fail')).rejects.toMatchObject({
      code: 'DESTINATION_UNAVAILABLE',
      retryable: true,
    });
  });

  it('the private-network escape hatch refuses to start in production', () => {
    expect(() =>
      loadOutboundConfig({ NODE_ENV: 'production', AUTOMATION_OUTBOUND_ALLOW_PRIVATE: '1' }),
    ).toThrow(/must not be set in production/);
    expect(
      loadOutboundConfig({
        NODE_ENV: 'production',
        AUTOMATION_OUTBOUND_ALLOW_PRIVATE: '1',
        AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION: 'I_UNDERSTAND',
      }).allowPrivate,
    ).toBe(true);
    expect(loadOutboundConfig({ NODE_ENV: 'production' }).allowPrivate).toBe(false);
  });
});

describe('secrets', () => {
  it('production without keys has no secret store; elsewhere a development key works', () => {
    expect(loadAutomationSecrets({ NODE_ENV: 'production' })).toBeNull();
    const dev = loadAutomationSecrets({ NODE_ENV: 'test' })!;
    const blob = dev.seal('hello', 'aad-1');
    expect(blob).not.toContain('hello');
    expect(dev.open(blob, 'aad-1')).toBe('hello');
    expect(() => dev.open(blob, 'aad-2')).toThrow();
  });
});

describe('templates and conditions (untrusted payload)', () => {
  const snapshot = {
    eventType: 'task.status_changed',
    resourceId: W1,
    payload: { to: 'submitted', revision: 3, projectId: W2, nested: { a: 'x' } },
  };

  it('evaluates conditions with own-property lookups only', () => {
    expect(conditionsHold([{ path: 'payload.to', op: 'eq', value: 'submitted' }], snapshot)).toBe(
      true,
    );
    expect(
      conditionsHold([{ path: 'payload.to', op: 'in', value: ['done', 'submitted'] }], snapshot),
    ).toBe(true);
    expect(conditionsHold([{ path: 'payload.missing', op: 'exists' }], snapshot)).toBe(false);
    expect(conditionsHold([{ path: 'payload.to', op: 'neq', value: 'submitted' }], snapshot)).toBe(
      false,
    );
    expect(readPath(snapshot, 'payload.__proto__')).toBeUndefined();
    expect(readPath(snapshot, 'payload.constructor')).toBeUndefined();
  });

  it('a whole reference keeps its type, an embedded one is interpolated', () => {
    expect(
      resolveTemplate(
        {
          id: '{{trigger.resourceId}}',
          rev: '{{ trigger.payload.revision }}',
          t: 'Task {{trigger.payload.nested.a}}!',
          n: 1,
        },
        { trigger: snapshot, run: { id: W3 } },
      ),
    ).toEqual({ id: W1, rev: 3, t: 'Task x!', n: 1 });
    expect(
      resolveTemplate({ a: '{{trigger.payload.nested}}x' }, { trigger: snapshot, run: { id: W3 } }),
    ).toEqual({
      a: 'x',
    });
  });
});

describe('definition validator', () => {
  const action: AutomationAction<{ projectId: string; revision: number }> = {
    key: 'task.create',
    inputSchema: z.strictObject({ projectId: z.uuid(), revision: z.number().int() }),
    requiredPermission: 'task.create',
    execute: () => Promise.resolve({}),
  };
  const registry = {
    get: (k: string) => (k === 'task.create' ? (action as AutomationAction<unknown>) : undefined),
  };
  const base = { trigger: { type: 'event', event: 'task.created' }, conditions: [] };

  it('accepts known actions with valid inputs and placeholders', () => {
    const r = validateDefinition(
      {
        ...base,
        actions: [
          {
            key: 'task.create',
            input: {
              projectId: '{{trigger.payload.projectId}}',
              revision: '{{trigger.payload.revision}}',
            },
          },
        ],
      },
      registry,
    );
    expect(r.ok).toBe(true);
  });

  it('rejects unsupported actions, bad references and invalid inputs, with paths', () => {
    const r = validateDefinition(
      {
        ...base,
        actions: [
          { key: 'shell.exec', input: {} },
          { key: 'task.create', input: { projectId: 'nope', revision: 1 } },
          { key: 'task.create', input: { projectId: '{{env.SECRET}}', revision: 1 } },
        ],
      },
      registry,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path)).toEqual(
      expect.arrayContaining(['actions.0.key', 'actions.1.input.projectId', 'actions.2.input']),
    );
  });

  it('rejects a structurally invalid definition', () => {
    expect(
      validateDefinition({ trigger: { type: 'event', event: 'x' }, actions: [] }, registry).ok,
    ).toBe(false);
  });
});

describe('sanitized step errors', () => {
  it('keeps public API codes, marks denials and hides internals', () => {
    expect(
      toStepError(new ForbiddenException({ code: 'FORBIDDEN', message: 'Access denied' })),
    ).toEqual({
      code: 'FORBIDDEN',
      message: 'Access denied',
      retryable: false,
      denied: true,
    });
    expect(
      toStepError(new NotFoundException({ code: 'NOT_FOUND', message: 'Task not found' })).denied,
    ).toBe(true);
    expect(
      toStepError(new UnprocessableEntityException({ code: 'VALIDATION_FAILED', message: 'bad' })),
    ).toMatchObject({
      retryable: false,
      denied: false,
    });
    expect(toStepError(new ServiceUnavailableException()).retryable).toBe(true);
    const internal = toStepError(new Error('connect ECONNREFUSED 10.0.0.7:5432 password=hunter2'));
    expect(internal).toEqual({
      code: 'ACTION_FAILED',
      message: 'The action failed unexpectedly',
      retryable: true,
      denied: false,
    });
    expect(
      toStepError(
        new OutboundError('DESTINATION_UNAVAILABLE', 'see https://x.example/a?token=1', true),
      ).message,
    ).toBe('see [url]');
    expect(toStepError(new ActionError('X_Y', 'msg', { denied: true }))).toMatchObject({
      denied: true,
      retryable: false,
    });
  });
});

describe('webhook raw body', () => {
  function fakeReq(url: string, chunks: Buffer[]) {
    const e = new EventEmitter() as EventEmitter & {
      url: string;
      method: string;
      body?: unknown;
      _body?: boolean;
    };
    e.url = url;
    e.method = 'POST';
    setImmediate(() => {
      for (const c of chunks) e.emit('data', c);
      e.emit('end');
    });
    return e;
  }
  const res = () => {
    const r = {
      code: 0,
      body: undefined as unknown,
      status(c: number) {
        r.code = c;
        return r;
      },
      setHeader() {},
      json(b: unknown) {
        r.body = b;
      },
    };
    return r;
  };

  it('captures the exact bytes for webhook routes and leaves other routes alone', async () => {
    const req = fakeReq('/api/v1/webhooks/automation/x', [Buffer.from('{"a"'), Buffer.from(':1}')]);
    await new Promise<void>((done) => webhookRawBody(req as never, res() as never, () => done()));
    expect(Buffer.isBuffer(req.body) && req.body.toString()).toBe('{"a":1}');
    const other = fakeReq('/api/v1/tasks', []);
    let called = false;
    webhookRawBody(other as never, res() as never, () => (called = true));
    expect(called).toBe(true);
    expect(other.body).toBeUndefined();
  });

  it('refuses oversized payloads with 413', async () => {
    const r = res();
    const req = fakeReq('/api/v1/webhooks/automation/x', [Buffer.alloc(300 * 1024)]);
    let nexted = false;
    webhookRawBody(req as never, r as never, () => (nexted = true));
    await new Promise((d) => setTimeout(d, 20));
    expect(r.code).toBe(413);
    expect(nexted).toBe(false);
  });
});
