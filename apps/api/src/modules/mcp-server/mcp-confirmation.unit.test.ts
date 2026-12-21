import { describe, expect, it } from 'vitest';
import { InMemoryRateLimitStore } from '../../common/security/rate-limit.store.js';
import { canonicalJson, CONFIRMATION_TTL_MS, McpConfirmations } from './mcp-confirmation.js';
import { generatePat, hashPat, isPatShaped, PAT_PREFIX } from './mcp-tokens.service.js';

const actor = { userId: 'u1', organizationId: 'o1' };
const make = (now: { t: number }) =>
  new McpConfirmations(Buffer.alloc(32, 7), new InMemoryRateLimitStore(() => now.t), () => now.t);

describe('McpConfirmations', () => {
  it('accepts a confirmation exactly once for the same actor, tool and arguments', async () => {
    const now = { t: 1_000 };
    const c = make(now);
    const token = c.issue(actor, 'delete_task', { id: 'a', v: 1 });
    expect(await c.consume(actor, 'delete_task', { v: 1, id: 'a' }, token)).toBe(true);
    expect(await c.consume(actor, 'delete_task', { id: 'a', v: 1 }, token)).toBe(false);
  });

  it('rejects other arguments, tools, actors, tampering and expiry', async () => {
    const now = { t: 1_000 };
    const c = make(now);
    const token = c.issue(actor, 'delete_task', { id: 'a' });
    expect(await c.consume(actor, 'delete_task', { id: 'b' }, token)).toBe(false);
    expect(await c.consume(actor, 'delete_project', { id: 'a' }, token)).toBe(false);
    expect(await c.consume({ ...actor, userId: 'u2' }, 'delete_task', { id: 'a' }, token)).toBe(
      false,
    );
    expect(await c.consume(actor, 'delete_task', { id: 'a' }, `${token}x`)).toBe(false);
    expect(await c.consume(actor, 'delete_task', { id: 'a' }, 'garbage')).toBe(false);
    now.t += CONFIRMATION_TTL_MS + 1;
    expect(await c.consume(actor, 'delete_task', { id: 'a' }, token)).toBe(false);
  });

  it('canonical JSON ignores key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(
      canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }),
    );
  });
});

describe('personal access tokens', () => {
  it('are prefixed, random and hashed with sha256', () => {
    const a = generatePat();
    const b = generatePat();
    expect(a.startsWith(PAT_PREFIX)).toBe(true);
    expect(a).not.toBe(b);
    expect(isPatShaped(a)).toBe(true);
    expect(isPatShaped('eyJhbGciOi.x.y')).toBe(false);
    expect(hashPat(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});
