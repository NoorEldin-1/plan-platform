import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { requireSecret } from '@plan/types';
import type { Actor } from '../organizations/actor.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';

/** A sensitive tool's confirmation token is valid this long. */
export const CONFIRMATION_TTL_MS = 5 * 60_000;

/** Canonical JSON (sorted keys) so the same arguments always hash the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const argsHash = (args: unknown): string =>
  createHash('sha256').update(canonicalJson(args), 'utf8').digest('base64url');

interface Claims {
  u: string;
  o: string;
  t: string;
  h: string;
  exp: number;
  jti: string;
}

/**
 * Confirmation tokens for sensitive MCP tools (owner ruling R1): an HMAC over who, where, which tool, which exact
 * arguments and until when. Single use: the token id is burnt in the shared rate-limit store on first use.
 */
export class McpConfirmations {
  constructor(
    private readonly key: Buffer,
    private readonly store: RateLimitStore,
    private readonly now: () => number = Date.now,
  ) {}

  issue(actor: Pick<Actor, 'userId' | 'organizationId'>, tool: string, args: unknown): string {
    const claims: Claims = {
      u: actor.userId,
      o: actor.organizationId,
      t: tool,
      h: argsHash(args),
      exp: this.now() + CONFIRMATION_TTL_MS,
      jti: randomUUID(),
    };
    const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  /** A keyed hash of the exact arguments: says whether two calls are the same without giving the arguments away. */
  fingerprint(args: unknown): string {
    return this.sign(`args:${canonicalJson(args)}`);
  }

  /** True exactly once for a valid, unexpired token issued for this actor, tool and arguments. */
  async consume(
    actor: Pick<Actor, 'userId' | 'organizationId'>,
    tool: string,
    args: unknown,
    token: string,
  ): Promise<boolean> {
    const [body, sig] = token.split('.');
    if (!body || !sig || token.split('.').length !== 2) return false;
    const expected = Buffer.from(this.sign(body), 'utf8');
    const given = Buffer.from(sig, 'utf8');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
    let claims: Claims;
    try {
      claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Claims;
    } catch {
      return false;
    }
    if (
      claims.u !== actor.userId ||
      claims.o !== actor.organizationId ||
      claims.t !== tool ||
      claims.h !== argsHash(args) ||
      typeof claims.exp !== 'number' ||
      claims.exp <= this.now()
    )
      return false;
    const first = await this.store.hit(
      `mcp:confirm:${claims.jti}`,
      1,
      CONFIRMATION_TTL_MS + 60_000,
    );
    return first.allowed;
  }

  private sign(body: string): string {
    return createHmac('sha256', this.key).update(body, 'utf8').digest('base64url');
  }
}

/** The confirmation key, derived from the API's existing server secret (no new secret to provision). */
export function confirmationKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const production = env.NODE_ENV === 'production';
  const secret = requireSecret(
    'INVITATION_SEAL_KEY (or SESSION_SECRET)',
    env.INVITATION_SEAL_KEY?.trim() ||
      env.SESSION_SECRET?.trim() ||
      (production ? undefined : 'plan-dev-only-mcp-confirmation'),
    { production },
  );
  return createHmac('sha256', secret).update('plan:mcp-confirmation:v1').digest();
}
