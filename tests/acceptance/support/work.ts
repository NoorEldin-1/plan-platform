import type { ActingClient, TwoOrgsFixture, UserHandle } from '@plan/testing';
import { expect } from 'vitest';
import { bodyOf, expectOk, type World } from './harness.js';

/** Paths of the work-management APIs the time, workload, dashboard and report scenarios exercise. */
export const v1 = (path: string): string => `/api/v1/${path}`;

type OrgFx = TwoOrgsFixture['orgA'];
export type RoleKey = keyof OrgFx['users'];

let seq = 0;
export const uniq = (s: string): string => `${s} ${Date.now().toString(36)}${++seq}`;

export interface Person {
  user: UserHandle;
  membershipId: string;
  client: ActingClient;
}

/** A default-role member of the seeded organization, as an acting client. */
export function seeded(w: World, org: OrgFx, role: RoleKey): Person {
  const user = org.users[role];
  return { user, membershipId: org.memberships[role].id, client: w.as(user, org.id) };
}

/** A brand new member of `org` holding `roleKey` at the given scope (organization by default). */
export async function addPerson(
  w: World,
  org: OrgFx,
  roleKey: string,
  options: {
    departmentId?: string | null;
    scope?: { type: 'organization' } | { type: 'project' | 'department'; id: string };
  } = {},
): Promise<Person> {
  const user = await w.factories.user({
    issuer: w.idp.issuer,
    email: `${uniq('person').replace(/ /g, '-')}@people.test`,
  });
  const membership = await w.factories.membership(org.id, user.id, {
    departmentId: options.departmentId ?? null,
  });
  await w.factories.grantRole(
    org.id,
    membership.id,
    roleKey,
    (options.scope ?? { type: 'organization' }) as never,
  );
  return { user, membershipId: membership.id, client: w.as(user, org.id) };
}

export interface ProjectRef {
  id: string;
  code: string;
}

/** A project owned by the project manager. `members` are added as contributors. */
export async function createProject(
  owner: ActingClient,
  ownerMembershipId: string,
  members: string[],
  over: Record<string, unknown> = {},
): Promise<ProjectRef> {
  const code = `A${String(++seq).padStart(4, '0')}`;
  const res = await owner.post(v1('projects'), {
    title: `Project ${code}`,
    code,
    ownerMembershipId,
    startDate: '2026-01-01',
    targetDate: '2027-12-31',
    currency: 'EGP',
    budget: '1000.00',
    members: members.map((membershipId) => ({ membershipId, role: 'contributor' })),
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return bodyOf(res);
}

export async function createTask(
  api: ActingClient,
  projectId: string,
  over: Record<string, unknown> = {},
): Promise<{ id: string; code: string; version: number }> {
  const res = await api.post(v1(`projects/${projectId}/tasks`), { title: 'Task', ...over });
  expect(res.status, res.text).toBe(201);
  return bodyOf(res);
}

/** A one-step approval template for `resourceType`, decided by `approverMembershipId`. Returns its key. */
export async function createApprovalTemplate(
  owner: ActingClient,
  ownerMembershipId: string,
  resourceType: string,
  approverMembershipId: string,
): Promise<string> {
  const key = `${resourceType}-${Date.now().toString(36)}${++seq}`;
  const res = await owner.post(v1('approvals/templates'), {
    key,
    name: `${resourceType} approval`,
    resourceType,
    definition: {
      exceptionOwner: { type: 'person', membershipId: ownerMembershipId },
      steps: [
        {
          key: 'manager',
          name: 'Manager',
          approvers: [{ type: 'person', membershipId: approverMembershipId }],
        },
      ],
    },
  });
  expect(res.status, res.text).toBe(201);
  return key;
}

/** Decides an approval request through the engine (the first open step). */
export async function decideRequest(
  approver: ActingClient,
  requestId: string,
  decision: 'approve' | 'reject' | 'request_changes',
  resourceRevision: number,
) {
  const req = expectOk(await approver.get(v1(`approvals/requests/${requestId}`)));
  return approver.post(v1(`approvals/requests/${requestId}/decisions`), {
    decision,
    resourceRevision,
    stepId: req.steps[0]?.id,
    ...(decision === 'approve' ? {} : { reason: 'please check the hours' }),
  });
}

export const addDays = (d: string, n: number): string =>
  new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/** Mon-Fri 09:00-17:00 with a 60 minute break: 420 working minutes a day. */
export const OFFICE_DAYS = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMinute: 540,
  endMinute: 1020,
  breakMinutes: 60,
}));

/** Sets the organization reporting time zone through the organization settings API. */
export async function setOrgTimeZone(
  owner: ActingClient,
  orgId: string,
  timeZone: string,
): Promise<void> {
  const org = expectOk(await owner.get(v1(`organizations/${orgId}`)));
  const res = await owner.patch(v1(`organizations/${orgId}`), {
    timeZone,
    expectedUpdatedAt: org.updatedAt,
  });
  expect(res.status, res.text).toBe(200);
}

/** Marks the outbox events of the given organizations dispatched (no dispatcher runs in this suite). */
export async function dispatchOutbox(w: World, orgIds: string[]): Promise<void> {
  for (const orgId of orgIds)
    await w.inOrg(
      orgId,
      (tx) =>
        tx.$executeRaw`UPDATE outbox_events SET dispatched_at = now() WHERE organization_id = ${orgId}::uuid AND dispatched_at IS NULL`,
    );
}

/**
 * A fixed-offset reporting zone in which it is about noon right now, so the organization's local calendar day cannot
 * change while a run lasts (results never depend on when CI happens to run). `localDay(n)` is the local date n days
 * from now.
 */
export function noonZone(now: Date = new Date()): {
  zone: string;
  localDay: (offset?: number) => string;
} {
  const hours = now.getUTCHours() + now.getUTCMinutes() / 60;
  let east = Math.round(12 - hours);
  if (east > 14) east -= 24;
  if (east < -12) east += 24;
  const zone = east === 0 ? 'UTC' : `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east)}`;
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  return {
    zone,
    localDay: (offset = 0) => format.format(new Date(Date.now() + offset * 86_400_000)),
  };
}
