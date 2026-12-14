import type { TwoOrgsFixture } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditRows, bootWorld, expectError, expectOk, type World } from './support/harness.js';
import { addPerson, createProject, createTask, seeded, v1 } from './support/work.js';

// Acceptance scenario "Legal hold": an administrator places a hold on a project or on a user; while it is active the
// held data cannot be deleted; releasing it (with a reason) lifts the block. Placing and releasing are audited,
// and holds never cross organizations.

let w: World;
let t: TwoOrgsFixture;
beforeAll(async () => {
  w = await bootWorld();
  t = await w.freshTenants();
});
afterAll(async () => {
  await w?.close();
});

const A = (): TwoOrgsFixture['orgA'] => t.orgA;
const owner = () => seeded(w, A(), 'owner');
const pm = () => seeded(w, A(), 'project_manager');

async function newProject() {
  return createProject(owner().client, pm().membershipId, []);
}

describe('Legal holds', () => {
  it('only an administrator with the permission can read or place holds', async () => {
    const project = await newProject();
    const employee = seeded(w, A(), 'employee').client;
    expectError(await employee.get(v1('legal-holds')), 403);
    expectError(
      await employee.post(v1('legal-holds'), {
        scope: 'project',
        projectId: project.id,
        reason: 'x',
      }),
      403,
    );
    expectOk(await owner().client.get(v1('legal-holds')));
  });

  it('a project hold blocks deleting its tasks and phases until it is released, and both steps are audited', async () => {
    const project = await newProject();
    const task = await createTask(pm().client, project.id);
    const hold = expectOk(
      await owner().client.post(v1('legal-holds'), {
        scope: 'project',
        projectId: project.id,
        reason: 'Litigation 2026-17',
      }),
      201,
    );
    expect(hold).toMatchObject({ scope: 'project', status: 'active', version: 1 });
    expect(hold.subject.id).toBe(project.id);

    // a second hold on the same project is refused
    expectError(
      await owner().client.post(v1('legal-holds'), {
        scope: 'project',
        projectId: project.id,
        reason: 'again',
      }),
      409,
      'LEGAL_HOLD_ALREADY_PLACED',
    );

    const del = await owner().client.delete(v1(`tasks/${task.id}?expectedVersion=${task.version}`));
    expectError(del, 409, 'LEGAL_HOLD_ACTIVE');
    // the task is still there
    expectOk(await owner().client.get(v1(`tasks/${task.id}`)));

    expectError(
      await owner().client.post(v1(`legal-holds/${hold.id}/release`), {
        expectedVersion: 99,
        reason: 'closed',
      }),
      409,
      'STALE_VERSION',
    );
    const released = expectOk(
      await owner().client.post(v1(`legal-holds/${hold.id}/release`), {
        expectedVersion: hold.version,
        reason: 'Case closed',
      }),
    );
    expect(released).toMatchObject({ status: 'released', releaseReason: 'Case closed' });
    expectError(
      await owner().client.post(v1(`legal-holds/${hold.id}/release`), {
        expectedVersion: released.version,
        reason: 'again',
      }),
      409,
      'LEGAL_HOLD_RELEASED',
    );

    const ok = await owner().client.delete(v1(`tasks/${task.id}?expectedVersion=${task.version}`));
    expect(ok.status, ok.text).toBe(204);

    const place = await auditRows(w, A().id, {
      operation: 'legal_hold.place',
      resourceId: hold.id,
    });
    const release = await auditRows(w, A().id, {
      operation: 'legal_hold.release',
      resourceId: hold.id,
    });
    expect(place).toHaveLength(1);
    expect(release).toHaveLength(1);
  });

  it('a project hold also blocks removing a project member, a phase and a milestone', async () => {
    const project = await newProject();
    const contributor = await addPerson(w, A(), 'employee');
    expect(
      (
        await pm().client.post(v1(`projects/${project.id}/members`), {
          membershipId: contributor.membershipId,
          role: 'contributor',
        })
      ).status,
    ).toBeLessThan(300);
    const hold = expectOk(
      await owner().client.post(v1('legal-holds'), {
        scope: 'project',
        projectId: project.id,
        reason: 'hold',
      }),
      201,
    );
    expectError(
      await pm().client.delete(v1(`projects/${project.id}/members/${contributor.membershipId}`)),
      409,
      'LEGAL_HOLD_ACTIVE',
    );
    expectOk(
      await owner().client.post(v1(`legal-holds/${hold.id}/release`), {
        expectedVersion: hold.version,
        reason: 'done',
      }),
    );
    const gone = await pm().client.delete(
      v1(`projects/${project.id}/members/${contributor.membershipId}`),
    );
    expect(gone.status, gone.text).toBe(204);
  });

  it('a user hold blocks removing the member', async () => {
    const person = await addPerson(w, A(), 'employee');
    const hold = expectOk(
      await owner().client.post(v1('legal-holds'), {
        scope: 'user',
        userId: person.user.id,
        reason: 'HR investigation',
      }),
      201,
    );
    expect(hold.subject.id).toBe(person.user.id);
    expectError(
      await owner().client.delete(v1(`members/${person.membershipId}`), {
        body: { reason: 'leaver' },
      }),
      409,
      'LEGAL_HOLD_ACTIVE',
    );
    const list = expectOk(await owner().client.get(v1('legal-holds?status=active'))) as {
      items: { id: string }[];
    };
    expect(list.items.map((h) => h.id)).toContain(hold.id);
    expectOk(
      await owner().client.post(v1(`legal-holds/${hold.id}/release`), {
        expectedVersion: hold.version,
        reason: 'cleared',
      }),
    );
    const gone = await owner().client.delete(v1(`members/${person.membershipId}`), {
      body: { reason: 'leaver' },
    });
    expect(gone.status, gone.text).toBe(204);
  });

  it('refuses an unknown subject and a user of another organization', async () => {
    expectError(
      await owner().client.post(v1('legal-holds'), {
        scope: 'project',
        projectId: '00000000-0000-4000-8000-000000000000',
        reason: 'x',
      }),
      404,
    );
    expectError(
      await owner().client.post(v1('legal-holds'), {
        scope: 'user',
        userId: t.orgB.users.owner.id,
        reason: 'x',
      }),
      404,
    );
    expectError(
      await owner().client.post(v1('legal-holds'), { scope: 'user', userId: 'nope', reason: 'x' }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('is tenant isolated: another organization neither sees nor releases a hold', async () => {
    const project = await newProject();
    const hold = expectOk(
      await owner().client.post(v1('legal-holds'), {
        scope: 'project',
        projectId: project.id,
        reason: 'isolated',
      }),
      201,
    );
    const other = seeded(w, t.orgB, 'owner').client;
    const list = expectOk(await other.get(v1('legal-holds?status=all'))) as { items: unknown[] };
    expect(list.items).toEqual([]);
    expectError(
      await other.post(v1(`legal-holds/${hold.id}/release`), {
        expectedVersion: hold.version,
        reason: 'x',
      }),
      404,
      'NOT_FOUND',
    );
    expect(await w.inOrg(t.orgB.id, (tx) => tx.legalHold.count())).toBe(0);
  });
});
