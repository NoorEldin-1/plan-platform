import { HttpException } from '@nestjs/common';
import { withSystem, type Membership, type PrismaClient, type Tx } from '@plan/database';
import type { TemplateDefinition } from '@plan/workflow-engine';
import type { UserHandle } from '@plan/testing';
import { expect } from 'vitest';
import type { OrgAccessHarness, TestOrg } from '../../testing/org-access-harness.js';
import type { Actor } from '../organizations/actor.js';
import type { ApprovalClock } from './approvals.clock.js';
import { ApprovalDelegationsService } from './approvals.delegations.service.js';
import { ApprovalHooks, type ApprovalResourceHook } from './approvals.hooks.js';
import { ApprovalsService } from './approvals.service.js';
import { ApprovalTemplatesService } from './approvals.templates.service.js';

/** Mutable clock shared by the services under test. */
export class TestClock implements ApprovalClock {
  private offsetMs = 0;
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
  advanceHours(hours: number): void {
    this.offsetMs += hours * 3_600_000;
  }
}

export interface Person {
  user: UserHandle;
  userId: string;
  membership: Membership;
  id: string;
  actor(): Promise<Actor>;
}

export interface World {
  h: OrgAccessHarness;
  t: TestOrg;
  orgId: string;
  clock: TestClock;
  hooks: ApprovalHooks;
  approvals: ApprovalsService;
  templates: ApprovalTemplatesService;
  delegations: ApprovalDelegationsService;
  departmentId: string;
  /** Owns the org: holds every permission (template management etc.). */
  owner: Person;
  /** Requests approvals (approval.request). Reports to `manager`; sits in the department. */
  requester: Person;
  /** Department manager, approver. Reports to `director`. */
  manager: Person;
  director: Person;
  ceo: Person;
  /** Members of role `finance` (approval.decide + approval.delegate). */
  fin1: Person;
  fin2: Person;
  /** Exception owner / escalation target. */
  boss: Person;
  /** Holds approval.decide; the usual delegate. */
  delegate: Person;
  /** Holds approval.request and approval.decide (to test self-approval). */
  both: Person;
  /** Holds only approval.read at org scope. */
  reader: Person;
  /** Holds approval.request only; unrelated to every request. */
  stranger: Person;
  /** Holds a permission that has nothing to do with approvals. */
  nobody: Person;
  person(
    roleKeys: string[],
    options?: {
      reportsTo?: Person;
      label?: string;
      status?: 'active' | 'suspended';
      departmentId?: string | null;
    },
  ): Promise<Person>;
  actorOf(p: Person): Promise<Actor>;
}

export async function buildWorld(h: OrgAccessHarness, hooks = new ApprovalHooks()): Promise<World> {
  const t = await h.freshOrg('Approvals');
  const orgId = t.org.id;
  const f = h.factories;
  const roles: Record<string, string[]> = {
    approver: ['approval.decide', 'approval.read'],
    decider: ['approval.decide'],
    requester: ['approval.request', 'approval.read'],
    finance: ['approval.decide', 'approval.read', 'approval.delegate'],
    both: ['approval.request', 'approval.decide'],
    reader: ['approval.read'],
    stranger: ['approval.request'],
    nobody: ['project.read'],
  };
  for (const [key, permissions] of Object.entries(roles)) {
    await f.role(orgId, { key, name: key, permissions });
  }
  const department = await f.department(orgId);
  const clock = new TestClock();

  let n = 0;
  const person: World['person'] = async (roleKeys, options = {}) => {
    const user = await f.user({
      issuer: h.issuer.issuer,
      displayName: options.label ?? `Member ${++n}`,
    });
    const membership = await f.membership(orgId, user.id, {
      departmentId: options.departmentId === undefined ? department.id : options.departmentId,
      ...(options.reportsTo ? { reportsToMembershipId: options.reportsTo.id } : {}),
      ...(options.status ? { status: options.status } : {}),
    });
    for (const key of roleKeys)
      await f.grantRole(orgId, membership.id, key, { type: 'organization' });
    return {
      user,
      userId: user.id,
      membership,
      id: membership.id,
      actor: () => h.actor(orgId, user),
    };
  };

  const ceo = await person(['approver'], { label: 'Chief Exec', departmentId: null });
  const director = await person(['approver'], { reportsTo: ceo, label: 'Director' });
  const manager = await person(['approver'], { reportsTo: director, label: 'Manager' });
  const requester = await person(['requester'], { reportsTo: manager, label: 'Requester' });
  const fin1 = await person(['finance'], { label: 'Finance One', departmentId: null });
  const fin2 = await person(['finance'], { label: 'Finance Two', departmentId: null });
  const boss = await person(['approver'], { label: 'Boss', departmentId: null });
  const delegate = await person(['approver'], { label: 'Delegate' });
  const both = await person(['both'], { reportsTo: manager, label: 'Both' });
  const reader = await person(['reader'], { label: 'Reader' });
  const stranger = await person(['stranger'], { label: 'Stranger' });
  const nobody = await person(['nobody'], { label: 'Nobody' });
  // department manager link (used by the department_manager approver type)
  await withSystem(
    (tx) =>
      tx.department.update({
        where: { id: department.id },
        data: { managerMembershipId: manager.id },
      }),
    {
      db: h.systemDb,
      context: { orgId },
    },
  );

  const owner: Person = {
    user: t.owner.user,
    userId: t.owner.user.id,
    membership: t.owner.membership,
    id: t.owner.membership.id,
    actor: () => h.actor(orgId, t.owner.user),
  };

  return {
    h,
    t,
    orgId,
    clock,
    hooks,
    approvals: new ApprovalsService(h.db, hooks, clock),
    templates: new ApprovalTemplatesService(h.db),
    delegations: new ApprovalDelegationsService(h.db, clock),
    departmentId: department.id,
    owner,
    requester,
    manager,
    director,
    ceo,
    fin1,
    fin2,
    boss,
    delegate,
    both,
    reader,
    stranger,
    nobody,
    person,
    actorOf: (p) => p.actor(),
  };
}

export const person = (membershipId: string) => ({ type: 'person' as const, membershipId });
export const role = (roleKey: string) => ({ type: 'role' as const, roleKey });

/** Plain JSON template definition (as the API receives it). */
export function def(
  w: World,
  steps: Record<string, unknown>[],
  extra: Partial<Record<keyof TemplateDefinition, unknown>> = {},
): Record<string, unknown> {
  return { exceptionOwner: person(w.boss.id), steps, ...extra };
}

export const stepOf = (key: string, approvers: unknown[], extra: Record<string, unknown> = {}) => ({
  key,
  name: key,
  approvers,
  ...extra,
});

let templateCounter = 0;
export const uniqueKey = (prefix = 'tpl'): string =>
  `${prefix}-${Date.now().toString(36)}-${++templateCounter}`;

/** Creates a template through the real service as the owner. Returns its id and key. */
export async function makeTemplate(
  w: World,
  definition: Record<string, unknown>,
  options: { resourceType?: string; key?: string } = {},
): Promise<{ id: string; key: string; resourceType: string }> {
  const owner = await w.owner.actor();
  const key = options.key ?? uniqueKey();
  const resourceType = options.resourceType ?? `rt-${key}`;
  const created = await w.templates.create(owner, { key, name: key, resourceType, definition });
  return { id: created.id, key, resourceType };
}

export const newResourceId = (): string => crypto.randomUUID();

/** Asserts that `p` rejects with an HttpException of this status (and optional code). */
export async function expectHttp(
  p: Promise<unknown>,
  status: number,
  code?: string,
): Promise<HttpException> {
  try {
    await p;
  } catch (e) {
    expect(e, `expected HTTP ${status} ${code ?? ''}, got ${String(e)}`).toBeInstanceOf(
      HttpException,
    );
    const ex = e as HttpException;
    expect(ex.getStatus(), JSON.stringify(ex.getResponse())).toBe(status);
    if (code) expect((ex.getResponse() as { code: string }).code).toBe(code);
    return ex;
  }
  throw new Error(`expected HTTP ${status} ${code ?? ''} but the call succeeded`);
}

export const sys = <T>(
  h: OrgAccessHarness,
  orgId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> => withSystem(fn, { db: h.systemDb as PrismaClient, context: { orgId } });

/** Outbox rows in causal order: rows of one transaction share createdAt, so order by the eventKey. */
export const outboxOf = async (h: OrgAccessHarness, orgId: string, requestId: string) => {
  const rows = await sys(h, orgId, (tx) =>
    tx.outboxEvent.findMany({ where: { resourceId: requestId } }),
  );
  const pos = (e: (typeof rows)[number]): [number, number] => {
    const [, version, index] = String(
      (e.payload as { eventKey?: string }).eventKey ?? '0:0:0',
    ).split(':');
    return [Number(version), Number(index)];
  };
  return rows.sort((a, b) => {
    const [av, ai] = pos(a);
    const [bv, bi] = pos(b);
    return av - bv || ai - bi;
  });
};

export const auditOf = (h: OrgAccessHarness, orgId: string, resourceId: string) =>
  sys(h, orgId, (tx) =>
    tx.auditLog.findMany({ where: { resourceId }, orderBy: { createdAt: 'asc' } }),
  );

/** A resource whose revision the test controls; implements the hook contract. */
export class FakeResource {
  revision = 1;
  exists = true;
  data: Record<string, unknown> | undefined;
  scope: { workspaceId?: string | null; projectId?: string | null } | undefined;
  outcomes: {
    requestId: string;
    outcome: string;
    resourceRevision: number;
    actorMembershipId: string | null;
    reason: string | null;
  }[] = [];
  vetoSubmit: HttpException | undefined;
  failOutcome: Error | undefined;
  /** Writes in the outcome hook go through the SAME tx: used to prove atomicity. */
  writeInHook: ((tx: Tx, outcome: string) => Promise<void>) | undefined;

  hook(resourceType: string): ApprovalResourceHook {
    return {
      resourceType,
      getSnapshot: async () =>
        this.exists
          ? {
              revision: this.revision,
              ...(this.data ? { data: this.data } : {}),
              ...(this.scope ? { scope: this.scope } : {}),
            }
          : null,
      beforeSubmit: async () => {
        if (this.vetoSubmit) throw this.vetoSubmit;
      },
      onOutcome: async (ctx) => {
        if (this.writeInHook) await this.writeInHook(ctx.tx, ctx.outcome);
        if (this.failOutcome) throw this.failOutcome;
        this.outcomes.push({
          requestId: ctx.requestId,
          outcome: ctx.outcome,
          resourceRevision: ctx.resourceRevision,
          actorMembershipId: ctx.actorMembershipId,
          reason: ctx.reason,
        });
      },
    };
  }
}
