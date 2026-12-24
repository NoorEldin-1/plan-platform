import 'reflect-metadata';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type {
  CredentialDto,
  EnvironmentDto,
  ProfileItemDto,
  ProjectProfileDto,
} from './profile.service.js';

// Delivery procedure (v1.2), task 8: the project profile, environments and sealed test accounts, on the real module
// stack and a real PostgreSQL (RLS enforced).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface ErrBody {
  error: { code: string; message: string };
}

type Role = keyof OrgAccessHarness['fx']['orgA']['users'];
const as = (role: Role): ActingClient => h.api.as(h.fx.orgA.users[role], h.fx.orgA.id);
const owner = (): ActingClient => as('owner');
const manager = (): ActingClient => as('department_manager');
const sys = <T>(fn: Parameters<typeof withSystem<T>>[0]) =>
  withSystem(fn, { db: h.systemDb, context: { orgId: h.fx.orgA.id } });

const SECRET = 'Tr0ub4dor&3-staging-only';
let seq = 0;
const code = (): string => `PF${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`;

/** A T1 project; the department manager holds Management and so is a project member. */
async function mkProject(): Promise<string> {
  const list = await owner().get<{ items: { id: string; code: string }[] }>('procedure-templates');
  expect(list.status, list.text).toBe(200);
  const t1 = list.body.items.find((t) => t.code === 'T1')!;
  const m = h.fx.orgA.memberships;
  const res = await owner().post<{ id: string }>('projects', {
    title: 'Client portal',
    code: code(),
    ownerMembershipId: m.project_manager.id,
    startDate: '2026-12-21',
    targetDate: '2027-04-30',
    procedure: {
      templateId: t1.id,
      chosenReason: 'An AI agent with integrations',
      roles: [
        { role: 'project_owner', membershipId: m.project_manager.id },
        { role: 'management', membershipId: m.department_manager.id },
      ],
    },
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

const envBody = (over: Record<string, unknown> = {}) => ({
  kind: 'staging',
  label: 'Staging',
  url: 'https://staging.example.com',
  requiresLogin: true,
  notes: 'Reset nightly',
  ...over,
});

async function mkEnv(p: string): Promise<EnvironmentDto> {
  const res = await manager().post<EnvironmentDto>(`projects/${p}/environments`, envBody());
  expect(res.status, res.text).toBe(201);
  return res.body;
}

async function mkCred(p: string, env: string): Promise<CredentialDto> {
  const res = await manager().post<CredentialDto>(`projects/${p}/environments/${env}/credentials`, {
    label: 'QA admin',
    username: 'qa@example.com',
    secret: SECRET,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('environments and test accounts', () => {
  it('only https environments are accepted', async () => {
    const p = await mkProject();
    const res = await manager().post<ErrBody>(
      `projects/${p}/environments`,
      envBody({ url: 'http://staging.example.com' }),
    );
    expect(res.status, res.text).toBe(422);
  });

  it('lists never carry the secret or its ciphertext, and the column is not plaintext', async () => {
    const p = await mkProject();
    const env = await mkEnv(p);
    const cred = await mkCred(p, env.id);
    expect(JSON.stringify(cred)).not.toContain(SECRET);

    const list = await manager().get<{ items: EnvironmentDto[] }>(`projects/${p}/environments`);
    expect(list.status, list.text).toBe(200);
    expect(list.body.items[0]!.credentials).toEqual([
      expect.objectContaining({ id: cred.id, label: 'QA admin', username: 'qa@example.com' }),
    ]);
    const profile = await manager().get<ProjectProfileDto>(`projects/${p}/profile`);
    expect(profile.status, profile.text).toBe(200);
    for (const text of [list.text, profile.text]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('v1.');
      expect(text).not.toMatch(/ciphertext/i);
    }

    const raw = await sys(
      (tx) =>
        tx.$queryRaw<{ secret_ciphertext: string }[]>`
        SELECT secret_ciphertext FROM environment_credentials WHERE id = ${cred.id}::uuid`,
    );
    expect(raw[0]!.secret_ciphertext).toMatch(/^v1\./);
    expect(raw[0]!.secret_ciphertext).not.toContain(SECRET);
  });

  it('a project member with project_secret.reveal reveals the secret; the audit row has no secret', async () => {
    const p = await mkProject();
    const env = await mkEnv(p);
    const cred = await mkCred(p, env.id);
    const res = await manager().post<{ secret: string }>(
      `projects/${p}/environments/${env.id}/credentials/${cred.id}/reveal`,
      {},
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.secret).toBe(SECRET);
    expect(res.headers.get('cache-control')).toContain('no-store');

    const audit = await sys((tx) =>
      tx.auditLog.findMany({
        where: { operation: 'procedure.credential.revealed', resourceId: p },
      }),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]!.summary).toMatchObject({ credentialId: cred.id, label: 'QA admin' });
    expect(JSON.stringify(audit[0])).not.toContain(SECRET);
  });

  it('reveal needs project membership: the organization owner outside the project gets 403', async () => {
    const p = await mkProject();
    const env = await mkEnv(p);
    const cred = await mkCred(p, env.id);
    const res = await owner().post<ErrBody>(
      `projects/${p}/environments/${env.id}/credentials/${cred.id}/reveal`,
      {},
    );
    expect(res.status, res.text).toBe(403);
  });

  it('a client gets 403; another tenant gets 404', async () => {
    const p = await mkProject();
    const env = await mkEnv(p);
    const cred = await mkCred(p, env.id);
    const path = `projects/${p}/environments/${env.id}/credentials/${cred.id}/reveal`;
    expect((await as('client').post(path, {})).status).toBe(403);
    expect((await as('client').get(`projects/${p}/profile`)).status).toBe(403);
    const foreign = h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
    expect((await foreign.post(path, {})).status).toBe(404);
    expect((await foreign.get(`projects/${p}/profile`)).status).toBe(404);
  });

  it('a changed secret is re-sealed; deleting the environment deletes its accounts', async () => {
    const p = await mkProject();
    const env = await mkEnv(p);
    const cred = await mkCred(p, env.id);
    const base = `projects/${p}/environments/${env.id}/credentials/${cred.id}`;
    const patched = await manager().patch(base, { secret: 'new-secret-123' });
    expect(patched.status, patched.text).toBe(200);
    const res = await manager().post<{ secret: string }>(`${base}/reveal`, {});
    expect(res.body.secret).toBe('new-secret-123');
    const del = await manager().delete(`projects/${p}/environments/${env.id}`);
    expect(del.status, del.text).toBe(204);
    const left = await sys((tx) => tx.environmentCredential.count({ where: { id: cred.id } }));
    expect(left).toBe(0);
  });

  it('an employee who is not allowed to manage the profile cannot add an environment', async () => {
    const p = await mkProject();
    const res = await as('employee').post(`projects/${p}/environments`, envBody());
    expect([403, 404]).toContain(res.status);
  });
});

describe('profile sections', () => {
  async function linkAll(p: string): Promise<Record<string, string[]>> {
    const stages = await sys((tx) =>
      tx.projectStage.findMany({
        where: { projectId: p, kind: 'stage', NOT: { profileSections: { isEmpty: true } } },
      }),
    );
    for (const s of stages) {
      await sys((tx) =>
        tx.stageOutput.updateMany({
          where: { stageId: s.id },
          data: {
            linkKind: 'url',
            url: `https://docs.example.com/${s.code}`,
            linkedAt: new Date(),
          },
        }),
      );
    }
    return Object.fromEntries(stages.map((s) => [s.code, s.profileSections]));
  }

  it('sections are the linked outputs of the stages that carry them', async () => {
    const p = await mkProject();
    const sections = await linkAll(p);
    const res = await manager().get<ProjectProfileDto>(`projects/${p}/profile`);
    expect(res.status, res.text).toBe(200);
    expect(res.body.access).toBe('full');
    expect(res.body.can).toEqual({ manage: true, reveal: true });
    for (const section of ['structure', 'logic', 'environments', 'marketing'] as const) {
      const codes = Object.entries(sections)
        .filter(([, s]) => s.includes(section))
        .map(([c]) => c);
      expect(codes.length, section).toBeGreaterThan(0);
      expect(new Set(res.body.sections[section].map((i) => i.stageCode))).toEqual(new Set(codes));
      expect(res.body.sections[section][0]!.url).toMatch(/^https:\/\/docs\.example\.com\//);
    }
    // S3 and S4 carry structure and logic, S9 / S11 environment links, S12 marketing (spec §3).
    expect(sections.S12).toContain('marketing');
  });

  it('nobody outside the project reads its profile, marketing included', async () => {
    const p = await mkProject();
    await linkAll(p);
    await mkEnv(p);
    const mm = as('marketing_manager');
    expect((await mm.get(`projects/${p}/profile`)).status).toBe(404);
    expect((await mm.get(`projects/${p}/environments`)).status).toBe(404);
  });

  it('people add, change and remove items by hand; they show next to the stage outputs', async () => {
    const p = await mkProject();
    const add = await manager().post<ProfileItemDto>(`projects/${p}/profile/items`, {
      section: 'logic',
      title: 'Pricing rules',
      url: 'https://docs.example.com/pricing',
      notes: 'Agreed with the client',
    });
    expect(add.status, add.text).toBe(201);
    expect(add.body).toMatchObject({ source: 'manual', linkKind: 'url', stageCode: null });
    const note = await manager().post<ProfileItemDto>(`projects/${p}/profile/items`, {
      section: 'structure',
      title: 'One database per region',
    });
    expect(note.body.linkKind).toBeNull();

    await linkAll(p);
    const read = async () =>
      (await manager().get<ProjectProfileDto>(`projects/${p}/profile`)).body.sections;
    const logic = (await read()).logic;
    expect(logic.some((i) => i.source === 'stage')).toBe(true);
    expect(logic.at(-1)).toMatchObject({ id: add.body.id, name: 'Pricing rules' });

    const path = `projects/${p}/profile/items/${add.body.id}`;
    const changed = await manager().patch<ProfileItemDto>(path, { title: 'Prices', url: null });
    expect(changed.status, changed.text).toBe(200);
    expect(changed.body).toMatchObject({ name: 'Prices', url: null, linkKind: null });
    expect(changed.body.notes).toBe('Agreed with the client');

    expect((await manager().request('DELETE', path)).status).toBe(204);
    expect((await read()).logic.some((i) => i.source === 'manual')).toBe(false);
    expect((await manager().request('DELETE', path)).status).toBe(404);
  });

  it('takes only https addresses and live files of the same project, and keeps such a file', async () => {
    const [p, other] = [await mkProject(), await mkProject()];
    const mkFile = (projectId: string) =>
      sys((tx) =>
        tx.storedFile.create({
          data: {
            organizationId: h.fx.orgA.id,
            uploadedByMembershipId: h.fx.orgA.memberships.department_manager.id,
            resourceType: 'project',
            resourceId: projectId,
            fileName: 'erd.pdf',
            declaredMime: 'application/pdf',
            detectedMime: 'application/pdf',
            sizeBytes: 10n,
            sha256: 'a'.repeat(64),
            storageKey: `files/profile-test/${projectId}`,
            // Scanned: until then a file is its uploader's business only, and the owner would get a 404.
            status: 'clean',
            scannedAt: new Date(),
            completedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
          },
        }),
      );
    const [mine, foreign] = [await mkFile(p), await mkFile(other)];
    const add = (body: Record<string, unknown>) =>
      manager().post<ProfileItemDto>(`projects/${p}/profile/items`, {
        section: 'structure',
        title: 'ERD',
        ...body,
      });
    expect((await add({ url: 'http://docs.example.com' })).status).toBe(422);
    expect((await add({ url: 'https://docs.example.com', fileId: mine.id })).status).toBe(422);
    expect((await add({ fileId: foreign.id })).status).toBe(404);
    const ok = await add({ fileId: mine.id });
    expect(ok.status, ok.text).toBe(201);
    expect(ok.body.file).toMatchObject({ id: mine.id, fileName: 'erd.pdf' });

    const kept = await owner().request('DELETE', `files/${mine.id}`);
    expect(kept.status, kept.text).toBe(409);
    expect((kept.body as { error: { details: unknown } }).error.details).toEqual({
      usedBy: 'profile_item',
    });
  });

  it('somebody who does not manage the profile, or is outside the project, cannot add to it', async () => {
    const p = await mkProject();
    const body = { section: 'logic', title: 'x' };
    expect([403, 404]).toContain(
      (await as('employee').post(`projects/${p}/profile/items`, body)).status,
    );
    const foreign = h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
    expect((await foreign.post(`projects/${p}/profile/items`, body)).status).toBe(404);
  });
});
