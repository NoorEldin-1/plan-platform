import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { VALKEY } from '../../readiness/readiness.module.js';
import type { Actor } from '../organizations/actor.js';

const TTL_SECONDS = 24 * 3600;

/**
 * The MCP client name (`initialize.clientInfo.name`) per user and organization. The server is stateless and only the
 * `initialize` request carries the name, so it is remembered (Valkey, a small in-process map without it) for the
 * audit rows of the tool calls that follow. Best effort: a lookup failure just leaves the name out.
 */
@Injectable()
export class McpClientNames {
  private readonly logger = new Logger(McpClientNames.name);
  private readonly local = new Map<string, { name: string; until: number }>();

  constructor(@Inject(VALKEY) private readonly valkey: Redis | null) {}

  private key(actor: Pick<Actor, 'userId' | 'organizationId'>): string {
    return `mcp:client:${actor.organizationId}:${actor.userId}`;
  }

  async remember(actor: Pick<Actor, 'userId' | 'organizationId'>, name: string): Promise<void> {
    const key = this.key(actor);
    if (this.local.size > 10_000) this.local.clear();
    this.local.set(key, { name, until: Date.now() + TTL_SECONDS * 1000 });
    if (!this.valkey) return;
    try {
      await this.valkey.set(key, name, 'EX', TTL_SECONDS);
    } catch (error) {
      this.logger.warn(`could not store the MCP client name: ${String(error)}`);
    }
  }

  async recall(actor: Pick<Actor, 'userId' | 'organizationId'>): Promise<string | undefined> {
    const key = this.key(actor);
    if (this.valkey) {
      try {
        const v = await this.valkey.get(key);
        if (v) return v;
      } catch {
        // fall through to the local copy
      }
    }
    const hit = this.local.get(key);
    return hit && hit.until > Date.now() ? hit.name : undefined;
  }
}
