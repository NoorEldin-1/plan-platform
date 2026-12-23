import { Injectable } from '@nestjs/common';
import type { Principal } from '@plan/permissions';

/** Everything an authorizer needs to decide, all derived server-side from the verified token. */
export interface ResourceSubscriptionContext {
  userId: string;
  organizationId: string;
  membershipId: string;
  principal: Principal;
  /** Resource type the client asked for (the one this authorizer was registered under). */
  type: string;
  /** Resource id the client asked for (a UUID, validated). */
  resourceId: string;
}

/**
 * Decides whether a user may receive events about one resource. MUST apply the same rules as the REST read
 * for that resource (permission engine + the organization's RLS), and must answer `false` both for
 * "forbidden" and "does not exist" (no existence oracle). It only ever sees the socket's OWN organization.
 */
export type ResourceAuthorizer = (ctx: ResourceSubscriptionContext) => Promise<boolean>;

/**
 * Resolves one subscription to EVERY resource room it stands for (for example all conversations of a person), with one
 * query instead of one per room. `null` refuses. The gateway asks again periodically and leaves rooms that are gone.
 */
export type GroupAuthorizer = (
  ctx: ResourceSubscriptionContext,
) => Promise<readonly { type: string; id: string }[] | null>;

/**
 * Registry of resource types a client can subscribe to. Deny by default: an unregistered type is refused.
 * Feature tasks register their type once at module init:
 *
 *   constructor(registry: ResourceAuthorizers) {
 *     registry.register('project', async (ctx) => this.projects.canRead(ctx));
 *   }
 */
@Injectable()
export class ResourceAuthorizers {
  private readonly byType = new Map<string, ResourceAuthorizer>();
  private readonly groups = new Map<string, GroupAuthorizer>();

  register(type: string, authorizer: ResourceAuthorizer): void {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(type))
      throw new Error('resource type must be lower_snake_case');
    if (this.byType.has(type) || this.groups.has(type))
      throw new Error(`A realtime authorizer for "${type}" is already registered`);
    this.byType.set(type, authorizer);
  }

  registerGroup(type: string, authorizer: GroupAuthorizer): void {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(type))
      throw new Error('resource type must be lower_snake_case');
    if (this.byType.has(type) || this.groups.has(type))
      throw new Error(`A realtime authorizer for "${type}" is already registered`);
    this.groups.set(type, authorizer);
  }

  getGroup(type: string): GroupAuthorizer | undefined {
    return this.groups.get(type);
  }

  get(type: string): ResourceAuthorizer | undefined {
    return this.byType.get(type);
  }

  types(): string[] {
    return [...this.byType.keys(), ...this.groups.keys()].sort();
  }
}

/**
 * The ONLY resource types an external client socket may subscribe to (the client portal). Every other type is
 * refused for a client before its authorizer runs, so a new internal type can never leak to a client by default.
 */
export const CLIENT_SUBSCRIBABLE_TYPES: ReadonlySet<string> = new Set(['portal_project']);
