import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { setTenantContext, withTenant, type PrismaClient } from '@plan/database';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { conflict, notFound } from '../organizations/errors.js';
import type { CreateMcpTokenInput } from './mcp-tokens.schemas.js';

export const PAT_PREFIX = 'plan_pat_';
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const PAT_RE = /^plan_pat_[0-9A-Za-z]{32}$/;
/** Live (not revoked, not expired) tokens one user may hold in one organization. */
export const MAX_LIVE_TOKENS = 10;

export type McpScope = 'read' | 'write';

export interface McpTokenDto {
  id: string;
  name: string;
  prefix: string;
  scopes: McpScope[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface VerifiedPat {
  tokenId: string;
  userId: string;
  organizationId: string;
  scopes: McpScope[];
}

/** `plan_pat_` + 32 base62 characters (190 bits), unbiased. */
export function generatePat(): string {
  let out = '';
  while (out.length < 32) {
    for (const b of randomBytes(48)) {
      if (b < 248 && out.length < 32) out += BASE62[b % 62];
    }
  }
  return PAT_PREFIX + out;
}

export const hashPat = (raw: string): string =>
  createHash('sha256').update(raw, 'utf8').digest('hex');
export const isPatShaped = (raw: string): boolean => PAT_RE.test(raw);

function toDto(r: {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}): McpTokenDto {
  return {
    id: r.id,
    name: r.name,
    prefix: r.tokenPrefix,
    scopes: r.scopes.filter((s): s is McpScope => s === 'read' || s === 'write'),
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
  };
}

/**
 * Personal access tokens for MCP clients without OAuth. Bound to the creating user in the acting organization; the
 * raw value is returned once and only its sha-256 hash is stored (lookup by hash = constant-time by construction).
 */
@Injectable()
export class McpTokensService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  /** Overridable in tests. */
  clock: () => Date = () => new Date();

  async list(actor: Actor): Promise<{ items: McpTokenDto[] }> {
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.mcpToken.findMany({
          where: { organizationId: actor.organizationId, userId: actor.userId },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
      { db: this.db },
    );
    return { items: rows.map(toDto) };
  }

  async create(
    actor: Actor,
    input: CreateMcpTokenInput,
  ): Promise<{ token: string; item: McpTokenDto }> {
    const now = this.clock();
    const raw = generatePat();
    const row = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        // Serialize concurrent creations of the same user (the limit is a count).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`mcp_tokens:${actor.organizationId}:${actor.userId}`}))`;
        const live = await tx.mcpToken.count({
          where: {
            organizationId: actor.organizationId,
            userId: actor.userId,
            revokedAt: null,
            expiresAt: { gt: now },
          },
        });
        if (live >= MAX_LIVE_TOKENS)
          throw conflict(
            'MCP_TOKEN_LIMIT',
            `At most ${MAX_LIVE_TOKENS} active tokens; revoke one first`,
          );
        const created = await tx.mcpToken.create({
          data: {
            organizationId: actor.organizationId,
            userId: actor.userId,
            name: input.name,
            tokenPrefix: raw.slice(0, 12),
            tokenHash: hashPat(raw),
            scopes: [...new Set(input.scopes)].sort(),
            expiresAt: new Date(now.getTime() + input.expiresInDays * 86_400_000),
            createdAt: now,
          },
        });
        await recordChange(tx, actor, {
          operation: 'mcp_token.create',
          resourceType: 'mcp_token',
          resourceId: created.id,
          summary: {
            name: created.name,
            prefix: created.tokenPrefix,
            scopes: created.scopes,
            expiresAt: created.expiresAt.toISOString(),
          },
        });
        return created;
      },
      { db: this.db },
    );
    return { token: raw, item: toDto(row) };
  }

  /** Revokes one of the caller's own tokens. Someone else's token (or an unknown id) is 404. */
  async revoke(actor: Actor, id: string): Promise<McpTokenDto> {
    const row = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const current = await tx.mcpToken.findFirst({
          where: { id, organizationId: actor.organizationId, userId: actor.userId },
        });
        if (!current) throw notFound('Token');
        if (current.revokedAt) return current;
        const updated = await tx.mcpToken.update({
          where: { id },
          data: { revokedAt: this.clock() },
        });
        await recordChange(tx, actor, {
          operation: 'mcp_token.revoke',
          resourceType: 'mcp_token',
          resourceId: id,
          summary: { name: current.name, prefix: current.tokenPrefix },
        });
        return updated;
      },
      { db: this.db },
    );
    return toDto(row);
  }

  /**
   * The token's owner and scopes when `raw` is a live token of `organizationId`; null otherwise (unknown, revoked,
   * expired, another organization's). Records the last use (at most once a minute).
   */
  async verify(raw: string, organizationId: string): Promise<VerifiedPat | null> {
    if (!isPatShaped(raw)) return null;
    const tokenHash = hashPat(raw);
    const now = this.clock();
    const row = await this.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: organizationId, mcpTokenHash: tokenHash });
      return tx.mcpToken.findFirst({ where: { tokenHash, organizationId } });
    });
    if (!row || row.revokedAt || row.expiresAt <= now) return null;
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) {
      await withTenant(
        organizationId,
        row.userId,
        (tx) => tx.mcpToken.update({ where: { id: row.id }, data: { lastUsedAt: now } }),
        { db: this.db },
      ).catch(() => undefined); // bookkeeping only: never fail the call over it
    }
    return {
      tokenId: row.id,
      userId: row.userId,
      organizationId: row.organizationId,
      scopes: row.scopes.filter((s): s is McpScope => s === 'read' || s === 'write'),
    };
  }
}
