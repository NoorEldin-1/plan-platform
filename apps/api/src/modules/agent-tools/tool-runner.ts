import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { PrismaClient } from '@plan/database';
import { can, orgResource, type Permission, type Principal } from '@plan/permissions';
import type { FeatureFlagKey, FeatureFlagMap } from '@plan/types';
import { isPrivilegedOperation, MFA_CONFIG, type MfaConfig } from '../../common/security/mfa.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordDenied, runWithAuditChannel } from '../organizations/audit.js';
import { holdsAnywhere } from '../organizations/authz.js';
import { holdsOrParticipates } from '../tasks/tasks.guard.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { FLAGGED_ROUTE_PREFIXES, flaggedRuleFor } from '../tenant-settings/flagged-routes.js';
import { toToolFailure } from './errors.js';
import { parseRoute, TOOL_REGISTRY } from './registry.js';
import { parseToolArgs, setToolServices } from './tool-input.js';
import type { ToolContext, ToolDef, ToolResult } from './tool.types.js';

/** Results above this size (UTF-8 JSON) are cut down and flagged `truncated: true`. */
export const TOOL_RESULT_MAX_BYTES = 64 * 1024;

/** The feature flag a tool's route belongs to (same table the controllers' coverage test uses). */
export function toolFeature(def: ToolDef): FeatureFlagKey | undefined {
  // Path parameter names differ between routes (`:id` vs `:projectId`): compare them as wildcards.
  const norm = (p: string): string => p.replace(/:[A-Za-z0-9_]+/g, ':id');
  const rules = FLAGGED_ROUTE_PREFIXES.map((r) => ({
    ...r,
    prefix: norm(r.prefix),
    ...(r.allow ? { allow: r.allow.map(norm) } : {}),
  }));
  return flaggedRuleFor(norm(parseRoute(def.route).path), rules)?.feature;
}

/** The coarse gate of the mirrored route (the service then checks the exact scope, exactly as for the UI). */
export function passesGate(principal: Principal, def: ToolDef): boolean {
  if (def.permission === null) return true;
  const perms = [def.permission, ...(def.alsoAccepts ?? [])] as Permission[];
  switch (def.gate ?? 'any') {
    case 'task':
      return perms.some((p) => holdsOrParticipates(principal, p));
    case 'org':
      return perms.some((p) => can(principal, p, orgResource(principal.organizationId)));
    default:
      return perms.some((p) => holdsAnywhere(principal, p));
  }
}

/**
 * Runs registry tools for an actor, the same way the HTTP route would: input validation (the controller's zod
 * schema), the module's feature flag, the route's permission gate, then the domain service with the user's own
 * Actor (so the service's exact-scope checks, RLS and audit all apply). The audit rows carry the channel.
 */
@Injectable()
export class ToolRunner implements OnModuleInit {
  /** The tools this runner serves (tests substitute their own). */
  protected registry: readonly ToolDef[] = TOOL_REGISTRY;

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly flags: FeatureFlagsService,
    private readonly moduleRef: ModuleRef,
    @Inject(MFA_CONFIG) private readonly mfa: MfaConfig,
  ) {}

  onModuleInit(): void {
    setToolServices(this.moduleRef);
  }

  /** The tools this actor may call now on this channel: feature on, the route's permission held somewhere. */
  async list(actor: Actor, channel: ToolContext['channel']): Promise<ToolDef[]> {
    const flags = await this.flags.resolve(actor.organizationId);
    return this.registry.filter(
      (t) => onChannel(t, channel) && flagOn(t, flags) && passesGate(actor.principal, t),
    );
  }

  /**
   * The MFA step-up of the mirrored route: with enforcement on, a privileged change is refused (and audited) unless
   * the caller's sign-in proved a second factor. Null when the call may go on.
   */
  async refuseWithoutMfa(
    actor: Actor,
    def: ToolDef,
    ctx: ToolContext,
  ): Promise<Extract<ToolResult, { ok: false }> | null> {
    if (this.mfa.enforcement === 'off' || def.kind !== 'write' || ctx.mfa) return null;
    const privileged = isPrivilegedOperation(this.mfa, {
      permissions: [...(def.permission ? [def.permission] : []), ...(def.alsoAccepts ?? [])],
      roleKeys: actor.principal.grants.map((g) => g.role.key),
    });
    if (!privileged) return null;
    await recordDenied(this.db, actingOn(actor, ctx), {
      operation: 'tool.call',
      resourceType: 'tool',
      resourceId: null,
      summary: { tool: def.name, permission: def.permission, code: 'MFA_REQUIRED' },
    });
    return {
      ok: false,
      code: 'MFA_REQUIRED',
      message:
        'This action needs a sign-in with a second factor: do it in Plane, after signing in with one',
    };
  }

  async run(actor: Actor, name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
    const def = this.registry.find((t) => t.name === name);
    if (!def || !onChannel(def, ctx.channel))
      return { ok: false, code: 'NOT_FOUND', message: `Unknown tool: ${name}` };

    const parsed = parseToolArgs(def.input, rawArgs);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`)
        .join('; ');
      return { ok: false, code: 'VALIDATION', message: issues };
    }

    const feature = toolFeature(def);
    if (feature && !(await this.flags.isEnabled(actor.organizationId, feature)))
      return {
        ok: false,
        code: 'FEATURE_DISABLED',
        message: `The ${feature} feature is not enabled for this organization`,
      };

    const acting = actingOn(actor, ctx);
    if (!passesGate(actor.principal, def)) {
      await recordDenied(this.db, acting, {
        operation: 'tool.call',
        resourceType: 'tool',
        resourceId: null,
        summary: { tool: def.name, permission: def.permission },
      });
      return { ok: false, code: 'FORBIDDEN', message: 'You do not have permission to do this' };
    }
    // After the permission check, like the guard: who may not do it learns nothing about MFA.
    const stepUp = await this.refuseWithoutMfa(actor, def, ctx);
    if (stepUp) return stepUp;

    try {
      const data = await runWithAuditChannel(acting, () =>
        Promise.resolve(def.run(acting, parsed.data, ctx)),
      );
      return { ok: true, ...trimResult(data) };
    } catch (error) {
      return toToolFailure(error);
    }
  }
}

/** The actor as the audit log must name them: through which channel, and which client. */
const actingOn = (actor: Actor, ctx: ToolContext): Actor => ({
  ...actor,
  channel: ctx.channel,
  ...(ctx.clientName ? { clientName: ctx.clientName.slice(0, 60) } : {}),
});

const onChannel = (def: ToolDef, channel: ToolContext['channel']): boolean =>
  !def.channels || def.channels.includes(channel);

function flagOn(def: ToolDef, flags: FeatureFlagMap): boolean {
  const feature = toolFeature(def);
  return !feature || flags[feature];
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8');

/**
 * Keeps a result under {@link TOOL_RESULT_MAX_BYTES}: a list (or the largest list inside an object, such as a page's
 * `items`) loses items from the end; anything else becomes a cut JSON string. Never throws.
 */
export function trimResult(data: unknown): { data: unknown; truncated: boolean } {
  if (data === undefined) return { data: null, truncated: false };
  if (bytes(data) <= TOOL_RESULT_MAX_BYTES) return { data, truncated: false };
  const fitArray = (arr: unknown[], wrap: (a: unknown[]) => unknown): unknown => {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (bytes(wrap(arr.slice(0, mid))) <= TOOL_RESULT_MAX_BYTES) lo = mid;
      else hi = mid - 1;
    }
    return wrap(arr.slice(0, lo));
  };
  if (Array.isArray(data)) return { data: fitArray(data, (a) => a), truncated: true };
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const key = Object.keys(obj)
      .filter((k) => Array.isArray(obj[k]))
      .sort((a, b) => bytes(obj[b]) - bytes(obj[a]))[0];
    if (key) {
      const out = fitArray(obj[key] as unknown[], (a) => ({ ...obj, [key]: a }));
      if (bytes(out) <= TOOL_RESULT_MAX_BYTES) return { data: out, truncated: true };
    }
  }
  const text = Buffer.from(JSON.stringify(data), 'utf8')
    .subarray(0, TOOL_RESULT_MAX_BYTES - 64)
    .toString('utf8');
  return { data: { text }, truncated: true };
}
