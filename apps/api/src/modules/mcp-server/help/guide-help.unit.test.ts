import 'reflect-metadata';
import { ROLES, SECTIONS } from '@plan/types/guide';
import { describe, expect, it } from 'vitest';
import { TOOL_REGISTRY } from '../../agent-tools/registry.js';
import { withLinks } from '../mcp-links.js';
import { SERVER_INSTRUCTIONS } from '../mcp-prompts.js';
import {
  HELP_TOPICS,
  normalize,
  PAGE_ENTRIES,
  renderTopic,
  searchHelp,
  tokens,
} from './guide-help.js';
import { matchPage, PAGE_TOOLS, pathOf, SCREENS } from './screens.js';

const ids = (q: string, lang?: 'en' | 'ar', n = 5): string[] =>
  searchHelp(q, lang, n).map((h) => h.id);

describe('normalize / tokens', () => {
  it('folds Arabic letter forms, diacritics and the definite article', () => {
    expect(normalize('الموافَقة')).toBe(normalize('الموافقه'));
    expect(normalize('إجراء')).toBe('اجراء');
    expect(tokens('المشاريع')).toEqual(tokens('مشاريع'));
    expect(tokens('Time & workload!')).toEqual(['time', 'workload']);
  });
});

describe('searchHelp ranking', () => {
  it('finds the right topic for an English query', () => {
    expect(ids('Every page, explained', 'en', 1)).toEqual(['pages']);
    expect(ids('approvals', 'en', 3)).toContain('page/approvals');
  });

  it('finds the right topic for an Arabic query', () => {
    expect(ids('الموافقات', 'ar', 3)).toContain('page/approvals');
    expect(ids('شرح كل صفحة', undefined, 1)).toEqual(['pages']);
  });

  it('shows Arabic titles for an Arabic query without lang', () => {
    const [first] = searchHelp('المشاريع');
    expect(first?.title).toMatch(/\p{Script=Arabic}/u);
  });

  it('a title match ranks above a body-only match, and nothing matches nonsense', () => {
    const hits = searchHelp('Projects', 'en', 25);
    const page = hits.findIndex((h) => h.id === 'page/projects');
    const bodyOnly = hits.findIndex((h) => !/project/i.test(h.title));
    expect(page).toBeGreaterThanOrEqual(0);
    if (bodyOnly >= 0) expect(page).toBeLessThan(bodyOnly);
    expect(searchHelp('zzqqxx')).toEqual([]);
    expect(searchHelp('   ')).toEqual([]);
  });
});

// Coverage: every guide section, page entry and role is reachable with its own title, in both languages.
describe('every guide topic is reachable via search_help', () => {
  const topics = [
    ...SECTIONS.map((s) => ({ id: s.id, title: s.title })),
    ...PAGE_ENTRIES.map((p) => ({ id: `page/${p.navId}`, title: p.name })),
    ...ROLES.map((r) => ({ id: `role/${r.key}`, title: r.name })),
  ];
  for (const lang of ['en', 'ar'] as const)
    it.each(topics.map((t) => [t.id, t.title[lang]] as const))(
      `${lang}: %s by "%s"`,
      (id, title) => {
        expect(ids(title, lang, 5)).toContain(id);
        expect(ids(title, undefined, 5)).toContain(id);
      },
    );

  it('every topic renders to markdown in both languages', () => {
    for (const t of HELP_TOPICS)
      for (const lang of ['en', 'ar'] as const) expect(renderTopic(t.id, lang), t.id).toBeTruthy();
    expect(renderTopic('nope', 'en')).toBeUndefined();
  });
});

describe('explain_page URL matching', () => {
  const id = '3f2b9c1e-8a7d-4e6f-9b0a-1c2d3e4f5a6b';

  it('reads paths out of full URLs', () => {
    expect(pathOf(`https://plan.example.com/projects/${id}/board?x=1#top`)).toBe(
      `/projects/${id}/board`,
    );
    expect(pathOf('tasks/abc/')).toBe('/tasks/abc');
  });

  it('matches dynamic segments and prefers static ones', () => {
    expect(matchPage(`/projects/${id}`)).toMatchObject({ path: '/projects/:id', params: { id } });
    expect(matchPage(`https://x.test/projects/${id}/procedure`)?.path).toBe(
      '/projects/:id/procedure',
    );
    expect(matchPage('/projects/new')?.path).toBe('/projects/new');
    expect(matchPage('/me/timesheets/review')?.path).toBe('/me/timesheets/review');
    expect(matchPage(`/tasks/${id}`)?.name.en).toBe('Task');
  });

  it('falls back to the longest guide page entry prefix', () => {
    expect(matchPage('/approvals/inbox')?.topic).toBe('page/approvals');
    expect(matchPage('/studio/queue')?.topic).toBe('page/studio');
    expect(matchPage('/no/such/screen')).toBeUndefined();
  });

  it('names only tools that exist', () => {
    const names = new Set(TOOL_REGISTRY.map((t) => t.name));
    const named = [...SCREENS.flatMap((s) => s.tools), ...Object.values(PAGE_TOOLS).flat()];
    expect(named.filter((n) => !names.has(n))).toEqual([]);
    for (const s of SCREENS)
      expect(
        HELP_TOPICS.some((t) => t.id === s.topic),
        s.path,
      ).toBe(true);
  });
});

describe('record links', () => {
  const origin = 'https://plan.example.com';
  const p = '11111111-1111-4111-8111-111111111111';
  const t = '22222222-2222-4222-8222-222222222222';

  it('adds the page url to a record, a list and a page of items', () => {
    expect(withLinks('get_project', { id: p }, {}, origin)).toEqual({
      id: p,
      url: `${origin}/projects/${p}`,
    });
    expect(withLinks('list_my_tasks', [{ id: t }], {}, origin)).toEqual([
      { id: t, url: `${origin}/tasks/${t}` },
    ]);
    expect(withLinks('list_tasks', { items: [{ id: t }], nextCursor: null }, {}, origin)).toEqual({
      items: [{ id: t, url: `${origin}/tasks/${t}` }],
      nextCursor: null,
    });
    expect(withLinks('get_project_procedure', { stages: [] }, { id: p }, origin)).toMatchObject({
      url: `${origin}/projects/${p}/procedure`,
    });
    expect(withLinks('list_change_requests', [{ id: t, projectId: p }], {}, origin)).toEqual([
      { id: t, projectId: p, url: `${origin}/projects/${p}/risks` },
    ]);
  });

  it('opens a post of the content plan in its month, not in the publishing studio', () => {
    const post = { id: t, plannedDate: '2033-01-05' };
    const url = `${origin}/studio/plan?month=2033-01&post=${t}`;
    for (const tool of [
      'create_content_plan_post',
      'get_content_plan_post',
      'convert_content_plan_idea',
      'take_content_plan_post_back',
    ])
      expect(withLinks(tool, post, {}, origin)).toEqual({ ...post, url });
    expect(withLinks('list_content_plan_posts', { items: [post] }, {}, origin)).toEqual({
      items: [{ ...post, url }],
    });
    expect(withLinks('archive_content_plan_post', post, {}, origin)).toEqual(post);
    expect(withLinks('list_content_plan_ideas', { items: [{ id: t }] }, {}, origin)).toEqual({
      items: [{ id: t, url: `${origin}/studio/plan/ideas` }],
    });
    expect(withLinks('get_post', { id: t }, {}, origin)).toEqual({
      id: t,
      url: `${origin}/studio/content/${t}`,
    });
  });

  it('leaves other tools and records without an id alone', () => {
    expect(withLinks('whoami', { id: p }, {}, origin)).toEqual({ id: p });
    expect(withLinks('get_task', { title: 'x' }, {}, origin)).toEqual({ title: 'x' });
    expect(withLinks('get_task', null, {}, origin)).toBeNull();
  });
});

describe('server instructions', () => {
  it('stay short and cover the essentials', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(3500);
    for (const word of [
      'S1..S12',
      'G1..G3',
      'uuid',
      'SENSITIVE',
      'Arabic',
      'search_help',
      'my_permissions',
    ])
      expect(SERVER_INSTRUCTIONS).toContain(word);
  });
});
