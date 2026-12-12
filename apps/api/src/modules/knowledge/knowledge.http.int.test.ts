import 'reflect-metadata';
import { withTenant, type Tx } from '@plan/database';
import type { ActingClient, UserHandle } from '@plan/testing';
import { expectForbidden, expectNotFound, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { FileAuthorizerRegistry } from '../files/index.js';
import type { Actor } from '../organizations/actor.js';
import { err, uuid0 } from '../sprints/planning.test-support.js';
import type { DocumentDetailDto, FolderDto, SearchHitDto } from './knowledge.service.js';

// Task 3.13: knowledge base against the real module stack and PostgreSQL (RLS, checks, FTS, grants).

let h: OrgAccessHarness;
let orgId: string;
let d1: string;
let d2: string;
let owner: ActingClient;
let ed1: ActingClient; // knowledge.read + manage in department 1
let ed2: ActingClient; // knowledge.read + manage in department 2
let dm1: ActingClient; // knowledge.read in department 1 only
let exec: ActingClient; // knowledge.read, organization-wide
let emp: ActingClient; // employee: no goal or knowledge permission by default
let nobody: ActingClient; // no knowledge permission
let other: ActingClient;
let d1Folder: string;
let ed1User: UserHandle;
let ed1b: ActingClient; // second manager of department 1
let ownerUser: UserHandle;
let dm1User: UserHandle;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('Knowledge');
  orgId = t.org.id;
  d1 = (await h.factories.department(orgId, { name: 'D1' })).id;
  d2 = (await h.factories.department(orgId, { name: 'D2' })).id;
  await h.factories.role(orgId, {
    key: 'kb_editor',
    name: 'KB editor',
    permissions: ['knowledge.read', 'knowledge.manage', 'file.read', 'file.upload'],
  });
  owner = h.api.as(t.owner.user, orgId);
  const e1 = await t.addMember('kb_editor', { scope: { type: 'department', id: d1 } });
  ed1 = h.api.as(e1.user, orgId);
  ed1User = e1.user;
  ownerUser = t.owner.user;
  ed1b = h.api.as(
    (await t.addMember('kb_editor', { scope: { type: 'department', id: d1 } })).user,
    orgId,
  );
  ed2 = h.api.as(
    (await t.addMember('kb_editor', { scope: { type: 'department', id: d2 } })).user,
    orgId,
  );
  const m = await t.addMember('department_manager', { scope: { type: 'department', id: d1 } });
  dm1 = h.api.as(m.user, orgId);
  dm1User = m.user;
  exec = h.api.as((await t.addMember('executive')).user, orgId);
  emp = h.api.as((await t.addMember('employee')).user, orgId);
  nobody = h.api.as((await t.addMember('publisher')).user, orgId);
  d1Folder = (await ed1.post<FolderDto>('knowledge/folders', { name: 'Editors', departmentId: d1 }))
    .body.id;
  const o2 = await h.freshOrg('KnowledgeOther');
  other = h.api.as(o2.owner.user, o2.org.id);
});
afterAll(async () => {
  await h?.close();
});

const rich = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
let seq = 0;
const uniq = (s: string): string => `${s}${++seq}`;

async function mkFolder(over: Record<string, unknown> = {}, api = owner): Promise<FolderDto> {
  const res = await api.post<FolderDto>('knowledge/folders', { name: uniq('Folder'), ...over });
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function mkDoc(over: Record<string, unknown> = {}, api = owner): Promise<DocumentDetailDto> {
  const res = await api.post<DocumentDetailDto>('knowledge/documents', {
    title: uniq('Doc'),
    ...(api === ed1 ? { folderId: d1Folder } : {}),
    kind: 'article',
    body: rich('Onboarding checklist for new designers'),
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function expectCode(
  res: { status: number; body: unknown; text: string },
  s: number,
  c: string,
) {
  expect(res.status, res.text).toBe(s);
  expect(err(res).code, res.text).toBe(c);
}
const ids = async (api: ActingClient, path: string) =>
  (await api.get<{ items: { id: string }[] }>(path)).body.items.map((i) => i.id);

describe('401 / 403 / 400 / 404', () => {
  it.each([
    ['GET', 'knowledge/folders'],
    ['POST', 'knowledge/documents'],
    ['GET', 'knowledge/search?q=a'],
    ['POST', `knowledge/documents/${uuid0}/review`],
  ])('%s /%s without a token is 401', async (method, path) => {
    await expectUnauthorized(
      await h.api
        .anonymous(orgId)
        .request(method, path, { body: method === 'POST' ? {} : undefined }),
    );
  });

  it('a member without knowledge permissions is 403', async () => {
    await expectForbidden(await nobody.get('knowledge/folders'));
    await expectForbidden(await nobody.get('knowledge/search?q=a'));
    await expectForbidden(await nobody.post('knowledge/documents', { title: 'x' }));
    await expectForbidden(await emp.post('knowledge/documents', { title: 'x' }));
  });

  it('readers cannot author or review', async () => {
    await expectForbidden(await dm1.post('knowledge/folders', { name: 'x', departmentId: d1 }));
    await expectForbidden(await exec.post('knowledge/documents', { title: 'x' }));
  });

  it('a manager of one department cannot author in another or at organization level', async () => {
    await expectForbidden(
      await ed1.post('knowledge/folders', { name: uniq('x'), departmentId: d2 }),
    );
    await expectForbidden(await ed1.post('knowledge/folders', { name: uniq('x') }));
    await expectForbidden(await ed1.post('knowledge/documents', { title: 'x' }));
  });

  it('malformed ids are 400, unknown ids 404, bad query 422', async () => {
    await expectCode(await owner.get('knowledge/documents/nope'), 400, 'INVALID_ID');
    await expectNotFound(await owner.get(`knowledge/documents/${uuid0}`));
    await expectNotFound(await owner.post('knowledge/documents', { title: 'x', folderId: uuid0 }));
    expect((await owner.get('knowledge/search')).status).toBe(422);
    expect((await owner.get('knowledge/search?q=a&limit=999')).status).toBe(422);
  });
});

describe('folders', () => {
  it('nests, inherits the department of the parent and refuses duplicates and non-empty deletes', async () => {
    const top = await mkFolder({ departmentId: d1 }, ed1);
    const kid = await mkFolder({ parentId: top.id, departmentId: d2 }, ed1);
    expect(kid.department?.id).toBe(d1);
    await expectCode(
      await ed1.post('knowledge/folders', { name: top.name.toUpperCase(), departmentId: d1 }),
      409,
      'KNOWLEDGE_FOLDER_NAME_TAKEN',
    );
    await mkDoc({ folderId: kid.id, kind: 'document' }, ed1);
    await expectCode(
      await ed1.delete(`knowledge/folders/${kid.id}?expectedVersion=${kid.version}`),
      409,
      'KNOWLEDGE_FOLDER_NOT_EMPTY',
    );
    const empty = await mkFolder({ departmentId: d1 }, ed1);
    expect(
      (await ed1.delete(`knowledge/folders/${empty.id}?expectedVersion=${empty.version}`)).status,
    ).toBe(204);
  });

  it('renames with optimistic concurrency', async () => {
    const f = await mkFolder();
    const ok = await owner.patch<FolderDto>(`knowledge/folders/${f.id}`, {
      expectedVersion: 1,
      name: uniq('Renamed'),
    });
    expect(ok.status, ok.text).toBe(200);
    await expectCode(
      await owner.patch(`knowledge/folders/${f.id}`, { expectedVersion: 1, name: 'again' }),
      409,
      'STALE_VERSION',
    );
  });

  it('lists only folders of readable departments', async () => {
    const f1 = await mkFolder({ departmentId: d1 });
    const f2 = await mkFolder({ departmentId: d2 });
    const org = await mkFolder();
    const seen = await ids(dm1, 'knowledge/folders');
    expect(seen).toContain(f1.id);
    expect(seen).not.toContain(f2.id);
    expect(seen).not.toContain(org.id);
    expect(await ids(exec, 'knowledge/folders')).toEqual(
      expect.arrayContaining([f1.id, f2.id, org.id]),
    );
  });
});

describe('documents', () => {
  it('a plain document is published at once; an article starts as a draft', async () => {
    const d = await mkDoc({ kind: 'document' });
    expect(d).toMatchObject({ status: 'published', kind: 'document' });
    expect(d.publishedAt).not.toBeNull();
    const a = await mkDoc();
    expect(a).toMatchObject({ status: 'draft', publishedAt: null });
  });

  it('sanitizes rich text and rejects non-documents', async () => {
    const evil = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'click',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        },
        { type: 'script', content: [{ type: 'text', text: 'x' }] },
      ],
    };
    const d = await mkDoc({ body: evil });
    expect(JSON.stringify(d.body)).not.toContain('javascript:');
    expect(JSON.stringify(d.body)).not.toContain('script');
    await expectCode(
      await owner.post('knowledge/documents', { title: 'x', body: { hello: 1 } }),
      422,
      'KNOWLEDGE_INVALID_BODY',
    );
  });

  it('runs the review flow: submit, no self-review, approve, edits locked, revise, archive', async () => {
    const a = await mkDoc({}, ed1);
    // Drafts are invisible to plain readers.
    await expectNotFound(await dm1.get(`knowledge/documents/${a.id}`));
    expect(await ids(dm1, 'knowledge/documents')).not.toContain(a.id);
    // The owner manages the organization, so sees the draft; the author edits it.
    expect((await owner.get(`knowledge/documents/${a.id}`)).status).toBe(200);
    const edited = await ed1.patch<DocumentDetailDto>(`knowledge/documents/${a.id}`, {
      expectedVersion: 1,
      title: 'Designer onboarding',
    });
    expect(edited.status, edited.text).toBe(200);

    const sub = await ed1.post<DocumentDetailDto>(`knowledge/documents/${a.id}/submit`, {
      expectedVersion: 2,
    });
    expect(sub.status, sub.text).toBe(200);
    expect(sub.body.status).toBe('in_review');
    await expectCode(
      await ed1.patch(`knowledge/documents/${a.id}`, { expectedVersion: 3, title: 'x' }),
      409,
      'KNOWLEDGE_INVALID_STATE',
    );
    // Maker-checker: the author cannot approve their own article.
    await expectCode(
      await ed1.post(`knowledge/documents/${a.id}/review`, {
        expectedVersion: 3,
        decision: 'approve',
      }),
      403,
      'KNOWLEDGE_SELF_REVIEW_FORBIDDEN',
    );
    // A reader cannot review at all.
    await expectForbidden(
      await dm1.post(`knowledge/documents/${a.id}/review`, {
        expectedVersion: 3,
        decision: 'approve',
      }),
    );

    const rej = await owner.post<DocumentDetailDto>(`knowledge/documents/${a.id}/review`, {
      expectedVersion: 3,
      decision: 'reject',
      note: 'Add the tooling section',
    });
    expect(rej.body).toMatchObject({ status: 'draft', reviewNote: 'Add the tooling section' });
    await ed1.post(`knowledge/documents/${a.id}/submit`, { expectedVersion: 4 });
    const ok = await owner.post<DocumentDetailDto>(`knowledge/documents/${a.id}/review`, {
      expectedVersion: 5,
      decision: 'approve',
    });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.status).toBe('published');
    expect(ok.body.publishedAt).not.toBeNull();
    // Now readers see it.
    expect((await dm1.get(`knowledge/documents/${a.id}`)).status).toBe(200);
    await expectCode(
      await ed1.patch(`knowledge/documents/${a.id}`, { expectedVersion: 6, title: 'x' }),
      409,
      'KNOWLEDGE_INVALID_STATE',
    );
    const rev = await ed1.post<DocumentDetailDto>(`knowledge/documents/${a.id}/revise`, {
      expectedVersion: 6,
    });
    expect(rev.body.status).toBe('draft');
    await expectNotFound(await dm1.get(`knowledge/documents/${a.id}`));
    const arch = await ed1.post<DocumentDetailDto>(`knowledge/documents/${a.id}/archive`, {
      expectedVersion: 7,
    });
    expect(arch.body.status).toBe('archived');
  });

  it('refuses to submit an empty article, a stale version and a self-designated reviewer', async () => {
    const empty = await mkDoc({ body: null }, ed1);
    await expectCode(
      await ed1.post(`knowledge/documents/${empty.id}/submit`, { expectedVersion: 1 }),
      422,
      'KNOWLEDGE_EMPTY_ARTICLE',
    );
    const a = await mkDoc({}, ed1);
    await expectCode(
      await ed1.post(`knowledge/documents/${a.id}/submit`, { expectedVersion: 9 }),
      409,
      'STALE_VERSION',
    );
    const me = await h.actor(orgId, ed1User);
    await expectCode(
      await ed1.post(`knowledge/documents/${a.id}/submit`, {
        expectedVersion: 1,
        reviewerMembershipId: me.membershipId,
      }),
      422,
      'KNOWLEDGE_SELF_REVIEW_FORBIDDEN',
    );
  });

  it('a designated reviewer must hold knowledge.manage in scope, and is then the only one who may decide', async () => {
    const a = await mkDoc({}, ed1);
    const dm = await h.actor(orgId, dm1User);
    // dm1 may read department 1 but not review there: refused at submit time.
    await expectCode(
      await ed1.post(`knowledge/documents/${a.id}/submit`, {
        expectedVersion: 1,
        reviewerMembershipId: dm.membershipId,
      }),
      422,
      'KNOWLEDGE_REVIEWER_NOT_ELIGIBLE',
    );
    const ow = await h.actor(orgId, ownerUser);
    const sub = await ed1.post(`knowledge/documents/${a.id}/submit`, {
      expectedVersion: 1,
      reviewerMembershipId: ow.membershipId,
    });
    expect(sub.status, sub.text).toBe(200);
    await expectCode(
      await ed1b.post(`knowledge/documents/${a.id}/review`, {
        expectedVersion: 2,
        decision: 'approve',
      }),
      403,
      'KNOWLEDGE_NOT_REVIEWER',
    );
    const ok = await owner.post(`knowledge/documents/${a.id}/review`, {
      expectedVersion: 2,
      decision: 'approve',
    });
    expect(ok.status, ok.text).toBe(200);
  });

  it('moving a document to a folder of another department follows that department', async () => {
    const f2 = await mkFolder({ departmentId: d2 });
    const d = await mkDoc({ kind: 'document' });
    expect(d.department).toBeNull();
    const moved = await owner.patch<DocumentDetailDto>(`knowledge/documents/${d.id}`, {
      expectedVersion: 1,
      folderId: f2.id,
    });
    expect(moved.body.department?.id).toBe(d2);
    await expectNotFound(await dm1.get(`knowledge/documents/${d.id}`));
  });

  it('lists published documents by folder for readers, and drafts for their author', async () => {
    const f = await mkFolder({ departmentId: d1 });
    const pub = await mkDoc({ kind: 'document', folderId: f.id }, ed1);
    const draft = await mkDoc({ folderId: f.id }, ed1);
    expect(await ids(dm1, `knowledge/documents?folderId=${f.id}`)).toEqual([pub.id]);
    expect(await ids(ed1, `knowledge/documents?folderId=${f.id}`)).toEqual(
      expect.arrayContaining([pub.id, draft.id]),
    );
    expect(await ids(ed2, `knowledge/documents?folderId=${f.id}`)).toEqual([]);
  });
});

describe('full-text search with permission filters', () => {
  it('finds by title and body, English and Arabic, ranked', async () => {
    const t = await mkDoc({
      kind: 'document',
      title: 'Quarterly brand guidelines',
      body: rich('Colors and typography'),
    });
    const ar = await mkDoc({
      kind: 'document',
      title: 'دليل الهوية',
      body: rich('الألوان والخطوط المعتمدة'),
    });
    const byTitle = await owner.get<{ items: SearchHitDto[] }>('knowledge/search?q=guidelines');
    expect(byTitle.body.items.map((i) => i.id)).toContain(t.id);
    const byBody = await owner.get<{ items: SearchHitDto[] }>('knowledge/search?q=typography');
    expect(byBody.body.items[0]?.snippet).toContain('<<typography>>');
    const arabic = await owner.get<{ items: SearchHitDto[] }>(
      `knowledge/search?q=${encodeURIComponent('الألوان')}`,
    );
    expect(arabic.body.items.map((i) => i.id)).toContain(ar.id);
  });

  it('never returns drafts, other departments or other organizations to a caller who cannot read them', async () => {
    const word = `zephyr${Date.now()}`;
    const inD1 = await mkDoc({
      kind: 'document',
      title: `${word} d1`,
      folderId: (await mkFolder({ departmentId: d1 })).id,
    });
    const inD2 = await mkDoc({
      kind: 'document',
      title: `${word} d2`,
      folderId: (await mkFolder({ departmentId: d2 })).id,
    });
    const orgWide = await mkDoc({ kind: 'document', title: `${word} org` });
    const draft = await mkDoc(
      { title: `${word} draft`, folderId: (await mkFolder({ departmentId: d1 })).id },
      ed1,
    );
    const hits = async (api: ActingClient) =>
      (await api.get<{ items: SearchHitDto[] }>(`knowledge/search?q=${word}`)).body.items.map(
        (i) => i.id,
      );

    expect((await hits(dm1)).sort()).toEqual([inD1.id].sort());
    expect((await hits(ed1)).sort()).toEqual([inD1.id, draft.id].sort());
    expect((await hits(ed2)).sort()).toEqual([inD2.id].sort());
    expect((await hits(exec)).sort()).toEqual([inD1.id, inD2.id, orgWide.id].sort());
    expect((await hits(owner)).sort()).toEqual([inD1.id, inD2.id, orgWide.id, draft.id].sort());
    expect(await hits(other)).toEqual([]);
  });

  it('treats operators in the query as plain text (no tsquery injection)', async () => {
    const res = await owner.get('knowledge/search?q=' + encodeURIComponent("a' | !:* & ("));
    expect(res.status, res.text).toBe(200);
  });
});

describe('attachments (files module)', () => {
  it('registers knowledge_document as a file target that follows document visibility', async () => {
    const reg = h.app.get(FileAuthorizerRegistry);
    const auth = reg.get('knowledge_document');
    expect(auth).toBeDefined();
    const draft = await mkDoc({ folderId: (await mkFolder({ departmentId: d1 })).id }, ed1);
    const pub = await mkDoc(
      { kind: 'document', folderId: (await mkFolder({ departmentId: d1 })).id },
      ed1,
    );
    const run = async (
      user: UserHandle,
      fn: (a: NonNullable<typeof auth>, actor: Actor, tx: Tx) => Promise<void>,
    ) => {
      const actor = await h.actor(orgId, user);
      return withTenant(orgId, actor.userId, (tx) => fn(auth!, actor, tx), { db: h.db });
    };
    const ok = (p: Promise<unknown>) => expect(p).resolves.toBeUndefined();
    const bad = async (p: Promise<unknown>, status: number) => {
      const e = await p.then(
        () => null,
        (x: unknown) => x as { getStatus(): number },
      );
      expect(e?.getStatus()).toBe(status);
    };

    await run(ed1User, async (a, actor, tx) => {
      await ok(a.authorizeRead(tx, actor, draft.id));
    });
    // dm1 holds knowledge.read but not file permissions on the draft: invisible draft is a 404.
    await run(dm1User, async (a, actor, tx) => {
      await bad(a.authorizeRead(tx, actor, draft.id), 404);
      await bad(a.authorizeUpload(tx, actor, pub.id), 403);
    });
  });
});
