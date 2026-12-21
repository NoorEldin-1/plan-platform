import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import {
  AiGateway,
  EMBEDDING_DIMENSION,
  mockEmbedding,
  type AiProvider,
  type ProviderChatResult,
} from '@plan/ai-sdk';
import { withSystem } from '@plan/database';
import { expectUnauthorized, type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { AiGatewayService, PrismaAiGatewayStore } from '../ai-gateway/index.js';
import {
  AiRetrievalService,
  SEMANTIC_SEARCHES_PER_MINUTE,
  vectorLiteral,
  type RetrievalHit,
} from '../ai/ai.retrieval.service.js';
import { FeatureFlagsService } from '../tenant-settings/index.js';
import type { GlobalSearchDto } from './global-search.schemas.js';

// Global search against the real module stack and PostgreSQL: every group applies the read rule of the module that
// owns it, a project the caller cannot open hides its tasks too, and nothing crosses organizations.

let h: OrgAccessHarness;
let orgId: string;
let owner: ActingClient;
let member: ActingClient; // employee on the open project only
let outsider: ActingClient; // employee on no project
let otherOwner: ActingClient;
const tag = `Zq${Math.floor(Math.random() * 90000) + 10000}`;

const mkProject = async (
  c: ActingClient,
  ownerMembershipId: string,
  title: string,
  members: string[],
) => {
  const res = await c.post<{ id: string; code: string }>('projects', {
    title,
    code: `GS${Math.floor(Math.random() * 9000) + 1000}`,
    ownerMembershipId,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    visibility: 'members',
    members: members.map((membershipId) => ({ membershipId, role: 'contributor' })),
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
};
const mkTask = async (c: ActingClient, projectId: string, title: string) => {
  const res = await c.post<{ id: string }>(`projects/${projectId}/tasks`, {
    title,
    status: 'todo',
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
};
/** A deliberate search (what the search page sends on submit): hybrid, `semantic=1`. */
const search = (c: ActingClient, q: string, type?: string, semantic = true) => {
  const qs = new URLSearchParams(type ? { q, type } : { q });
  if (semantic) qs.set('semantic', '1');
  return c.get<GlobalSearchDto>(`search?${qs.toString()}`);
};

let openProject: { id: string; code: string };
let secretProject: { id: string; code: string };

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('GlobalSearch');
  orgId = t.org.id;
  owner = h.api.as(t.owner.user, orgId);
  const m = await t.addMember('employee', { label: `${tag} Member` });
  member = h.api.as(m.user, orgId);
  outsider = h.api.as((await t.addMember('employee', { label: 'Outsider' })).user, orgId);
  openProject = await mkProject(owner, t.owner.membership.id, `${tag} open`, [m.membership.id]);
  secretProject = await mkProject(owner, t.owner.membership.id, `${tag} secret`, []);
  await mkTask(owner, openProject.id, `${tag} visible task`);
  await mkTask(owner, secretProject.id, `${tag} hidden task`);

  const o2 = await h.freshOrg('GlobalSearchOther');
  otherOwner = h.api.as(o2.owner.user, o2.org.id);
  await o2.addMember('employee', { label: `${tag} Foreigner` });
  await mkProject(otherOwner, o2.owner.membership.id, `${tag} foreign`, []);
});
afterAll(async () => {
  await h?.close();
});

describe('GET /search', () => {
  it.each(['projects', 'tasks', 'people', 'articles'])(
    'each group answers on its own for the owner (%s)',
    async (type) => {
      const res = await search(owner, tag, type);
      expect(res.status, `${type}: ${res.text}`).toBe(200);
    },
  );

  it('the owner finds every project and task of the organization, and its people', async () => {
    const res = await search(owner, tag);
    expect(res.status, res.text).toBe(200);
    const g = res.body.groups;
    expect(g.projects.map((p) => p.id).sort()).toEqual([openProject.id, secretProject.id].sort());
    expect(g.tasks.map((x) => x.title).sort()).toEqual([
      `${tag} hidden task`,
      `${tag} visible task`,
    ]);
    expect(g.people.map((p) => p.displayName)).toEqual([`${tag} Member`]);
  });

  it('a member sees only the project they belong to, and only its tasks', async () => {
    const res = await search(member, tag);
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.projects.map((p) => p.id)).toEqual([openProject.id]);
    expect(res.body.groups.tasks.map((x) => x.title)).toEqual([`${tag} visible task`]);
    expect(res.body.groups.tasks[0]!.project.id).toBe(openProject.id);
  });

  it('someone on no project finds no project and no task, even by exact code', async () => {
    const res = await search(outsider, secretProject.code);
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.projects).toEqual([]);
    expect(res.body.groups.tasks).toEqual([]);
  });

  it('never returns anything from another organization', async () => {
    const res = await search(owner, tag);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('foreign');
    expect(text).not.toContain('Foreigner');
    const theirs = await search(otherOwner, tag);
    expect(theirs.body.groups.projects.map((p) => p.title)).toEqual([`${tag} foreign`]);
    expect(theirs.body.groups.tasks).toEqual([]);
  });

  it('`type` narrows the answer to one group', async () => {
    const res = await search(owner, tag, 'tasks');
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.tasks.length).toBe(2);
    expect(res.body.groups.projects).toEqual([]);
    expect(res.body.groups.people).toEqual([]);
  });

  it('validates the query (422) and needs a session (401)', async () => {
    expect((await owner.get('search')).status).toBe(422);
    expect((await owner.get('search?q=%20')).status).toBe(422);
    expect((await owner.get(`search?q=${'x'.repeat(101)}`)).status).toBe(422);
    expect((await owner.get('search?q=a&type=files')).status).toBe(422);
    expect((await owner.get('search?q=a&extra=1')).status).toBe(422);
    expect((await owner.get('search?q=a&semantic=yes')).status).toBe(422);
    await expectUnauthorized(await h.api.anonymous().get('search?q=a'));
  });
});

// ---- ASSIST-11: Arabic-aware keyword matching + semantic merge ------------------------------------

/** One fixed direction: the test's "meaning" of a leave request, in both languages. */
const LEAVE = Array.from({ length: EMBEDDING_DIMENSION }, (_, i) => (i === 0 ? 1 : 0));

/** Embeds "leave request(s)" onto {@link LEAVE}; anything else gets the deterministic (unrelated) mock vector. */
class LeaveProvider implements AiProvider {
  readonly id = 'mock';
  readonly kind = 'local' as const;
  readonly chatModels = ['mock-chat'];
  readonly embeddingModel = 'mock-embed';
  readonly costPer1kTokensMicros = 0;
  embedded = 0;
  async chat(): Promise<ProviderChatResult> {
    return {
      content: null,
      toolCalls: [],
      usage: { promptTokens: 1, completionTokens: 1 },
      finishReason: 'stop',
    };
  }
  async embed(req: { input: string[] }) {
    this.embedded += req.input.length;
    return {
      vectors: req.input.map((t) => (/leave request/i.test(t) ? LEAVE : mockEmbedding(t))),
      usage: { promptTokens: req.input.length, completionTokens: 0 },
    };
  }
}

async function withProvider<T>(provider: AiProvider, fn: () => Promise<T>): Promise<T> {
  const service = h.app.get(AiGatewayService) as unknown as { gateway: AiGateway };
  const original = service.gateway;
  service.gateway = new AiGateway({
    providers: [provider],
    store: new PrismaAiGatewayStore(h.db),
    flags: h.app.get(FeatureFlagsService),
    timeoutMs: 2_000,
    breaker: { failureThreshold: 100, cooldownMs: 1 },
  });
  try {
    return await fn();
  } finally {
    service.gateway = original;
  }
}

describe('hybrid search (ASSIST-11)', () => {
  const TITLE = 'صفحة طلب الإجازة للموظف';
  let org: string;
  let boss: ActingClient;
  let staff: ActingClient; // employee on no project, cannot read the draft page
  let page: { id: string };
  let task: { id: string };
  let hrProject: { id: string; code: string };
  let hiddenProject: { id: string; code: string };
  let hiddenTask: { id: string };

  const putChunk = (c: {
    type: 'task' | 'project' | 'knowledge_document';
    id: string;
    projectId?: string | null;
    title: string;
  }) =>
    withSystem(
      (tx) =>
        tx.$executeRaw`INSERT INTO "embeddings" ("organization_id", "source_type", "source_id", "chunk_index",
                          "project_id", "department_id", "title", "content", "content_hash", "embedding", "model")
                       VALUES (${org}::uuid, ${c.type}, ${c.id}::uuid, 0, ${c.projectId ?? null}::uuid, NULL,
                               ${c.title}, ${c.title}, ${createHash('sha256').update(randomUUID()).digest('hex')},
                               ${vectorLiteral(LEAVE)}::vector, 'mock-embed')`,
      { db: h.systemDb, context: { orgId: org } },
    );

  beforeAll(async () => {
    const t = await h.freshOrg('GlobalSearchHybrid');
    org = t.org.id;
    boss = h.api.as(t.owner.user, org);
    staff = h.api.as((await t.addMember('employee', { label: 'Hybrid staff' })).user, org);
    const doc = await boss.post<{ id: string }>('knowledge/documents', {
      title: TITLE,
      kind: 'article',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'نموذج وخطوات' }] }],
      },
    });
    expect(doc.status, doc.text).toBe(201);
    page = doc.body;
    hrProject = await mkProject(boss, t.owner.membership.id, 'مشروع الموارد البشرية', []);
    task = await mkTask(boss, hrProject.id, TITLE);
    hiddenProject = await mkProject(boss, t.owner.membership.id, 'Board only', []);
    hiddenTask = await mkTask(boss, hiddenProject.id, 'Board leave requests review');
  });

  it('finds the page and the task by «طلبات الإجازة» (plural, other alef form) on the keyword path alone', async () => {
    const res = await search(boss, 'طلبات الإجازة');
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.articles.map((a) => a.id)).toContain(page.id);
    expect(res.body.groups.tasks.map((x) => x.id)).toContain(task.id);
  });

  it('finds them by "leave requests" through the semantic path, with one embedding call', async () => {
    // No vectors yet: keyword only, and no embedding is paid for.
    const before = new LeaveProvider();
    const empty = await withProvider(before, () => search(boss, 'leave requests', 'articles'));
    expect(empty.status, empty.text).toBe(200);
    expect(empty.body.groups.articles.map((a) => a.id)).not.toContain(page.id);
    expect(before.embedded).toBe(0);

    await putChunk({ type: 'knowledge_document', id: page.id, title: TITLE });
    await putChunk({ type: 'task', id: task.id, projectId: hrProject.id, title: TITLE });
    await putChunk({
      type: 'task',
      id: hiddenTask.id,
      projectId: hiddenProject.id,
      title: 'Board',
    });

    const provider = new LeaveProvider();
    const res = await withProvider(provider, () => search(boss, 'leave requests'));
    expect(res.status, res.text).toBe(200);
    expect(res.body.groups.articles.map((a) => a.id)).toContain(page.id);
    expect(res.body.groups.tasks.map((x) => x.id)).toContain(task.id);
    expect(provider.embedded).toBe(1);

    // The employee reads neither the draft page nor the board project: nothing of it comes back.
    const theirs = await withProvider(new LeaveProvider(), () => search(staff, 'leave requests'));
    expect(theirs.status, theirs.text).toBe(200);
    const ids = JSON.stringify(theirs.body);
    expect(ids).not.toContain(page.id);
    expect(ids).not.toContain(hiddenTask.id);
    expect(ids).not.toContain(task.id);
  });

  it('with AI off it is keyword only, without an error or an embedding call', async () => {
    const off = await boss.patch('settings/feature-flags', { flags: { ai: false } });
    expect(off.status, off.text).toBe(200);
    try {
      const provider = new LeaveProvider();
      const res = await withProvider(provider, () => search(boss, 'leave requests'));
      expect(res.status, res.text).toBe(200);
      expect(res.body.groups.articles.map((a) => a.id)).not.toContain(page.id);
      expect(provider.embedded).toBe(0);
      const ar = await search(boss, 'طلبات الإجازة', 'articles');
      expect(ar.body.groups.articles.map((a) => a.id)).toContain(page.id);
    } finally {
      await boss.patch('settings/feature-flags', { flags: { ai: true } });
    }
  });

  it('without semantic=1 (typing) it is keyword only: no embedding call', async () => {
    const provider = new LeaveProvider();
    const res = await withProvider(provider, () =>
      search(boss, 'leave requests typed', undefined, false),
    );
    expect(res.status, res.text).toBe(200);
    expect(provider.embedded).toBe(0);
  });

  it('two identical searches pay for one embedding (query cache)', async () => {
    const provider = new LeaveProvider();
    await withProvider(provider, async () => {
      expect((await search(boss, 'leave requests cached once')).status).toBe(200);
      expect((await search(boss, '  Leave requests   cached once ')).status).toBe(200);
    });
    expect(provider.embedded).toBe(1);
  });

  it('over the per-user semantic limit it stops embedding but still answers by keyword', async () => {
    const t = await h.freshOrg('GlobalSearchLimit');
    const lOrg = t.org.id;
    const lBoss = h.api.as(t.owner.user, lOrg);
    const doc = await lBoss.post<{ id: string }>('knowledge/documents', {
      title: TITLE,
      kind: 'article',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
      },
    });
    expect(doc.status, doc.text).toBe(201);
    await withSystem(
      (tx) =>
        tx.$executeRaw`INSERT INTO "embeddings" ("organization_id", "source_type", "source_id", "chunk_index",
                          "project_id", "department_id", "title", "content", "content_hash", "embedding", "model")
                       VALUES (${lOrg}::uuid, 'knowledge_document', ${doc.body.id}::uuid, 0, NULL, NULL,
                               ${TITLE}, ${TITLE}, ${createHash('sha256').update(randomUUID()).digest('hex')},
                               ${vectorLiteral(LEAVE)}::vector, 'mock-embed')`,
      { db: h.systemDb, context: { orgId: lOrg } },
    );
    const provider = new LeaveProvider();
    await withProvider(provider, async () => {
      for (let i = 0; i < SEMANTIC_SEARCHES_PER_MINUTE + 3; i++) {
        const res = await search(lBoss, `limit probe ${randomUUID()}`);
        expect(res.status, res.text).toBe(200);
      }
      expect(provider.embedded).toBe(SEMANTIC_SEARCHES_PER_MINUTE);
      const kw = await search(lBoss, 'طلبات الإجازة', 'articles');
      expect(kw.status, kw.text).toBe(200);
      expect(kw.body.groups.articles.map((a) => a.id)).toContain(doc.body.id);
    });
    expect(provider.embedded).toBe(SEMANTIC_SEARCHES_PER_MINUTE);
  });

  it('drops a semantic hit the caller cannot open (re-checked with the keyword rules)', async () => {
    const retrieval = h.app.get(AiRetrievalService);
    const original = retrieval.semantic.bind(retrieval);
    const hit = (sourceType: RetrievalHit['sourceType'], sourceId: string): RetrievalHit => ({
      sourceType,
      sourceId,
      title: 'x',
      snippet: 'x',
      score: 0.99,
    });
    retrieval.semantic = async () => [
      hit('task', hiddenTask.id),
      hit('project', hiddenProject.id),
      hit('knowledge_document', page.id),
    ];
    try {
      const theirs = await search(staff, 'quarterly anything');
      expect(theirs.status, theirs.text).toBe(200);
      expect(theirs.body.groups.tasks).toEqual([]);
      expect(theirs.body.groups.projects).toEqual([]);
      expect(theirs.body.groups.articles).toEqual([]);
      // The same candidates are returned to someone allowed to open them.
      const mine = await search(boss, 'quarterly anything');
      expect(mine.body.groups.tasks.map((x) => x.id)).toEqual([hiddenTask.id]);
      expect(mine.body.groups.projects.map((p) => p.id)).toEqual([hiddenProject.id]);
      expect(mine.body.groups.articles.map((a) => a.id)).toEqual([page.id]);
    } finally {
      retrieval.semantic = original;
    }
  });

  it('drops a weak semantic-only project hit, keeps a strong one, never drops a keyword hit', async () => {
    const retrieval = h.app.get(AiRetrievalService);
    const original = retrieval.semantic.bind(retrieval);
    const hit = (sourceType: RetrievalHit['sourceType'], sourceId: string, score: number) => ({
      sourceType,
      sourceId,
      title: 'x',
      snippet: 'x',
      score,
    });
    try {
      // Semantic-only: below SEMANTIC_ONLY_MIN_SCORE.project is dropped (the «طلبات الإجازة» -> clinic app case).
      retrieval.semantic = async () => [hit('project', hiddenProject.id, 0.42)];
      const weak = await search(boss, 'quarterly anything');
      expect(weak.status, weak.text).toBe(200);
      expect(weak.body.groups.projects).toEqual([]);
      // Strong semantic-only: kept.
      retrieval.semantic = async () => [hit('project', hiddenProject.id, 0.8)];
      const strong = await search(boss, 'quarterly anything');
      expect(strong.body.groups.projects.map((p) => p.id)).toEqual([hiddenProject.id]);
      // Keyword hit with a weak semantic score: still found.
      retrieval.semantic = async () => [hit('project', hrProject.id, 0.31)];
      const kw = await search(boss, 'الموارد البشرية');
      expect(kw.body.groups.projects.map((p) => p.id)).toContain(hrProject.id);
    } finally {
      retrieval.semantic = original;
    }
  });
});
