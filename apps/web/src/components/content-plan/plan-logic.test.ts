import { describe, expect, it } from 'vitest';
import type { PlanPost } from '../../lib/api/content-plan';
import {
  draftOf,
  draftPatch,
  draftProblems,
  emptyDraft,
  parseCount,
  parsePlanView,
  partlyOut,
  planHref,
  planQuery,
  shiftMonthKey,
  togglePlatform,
  withChannels,
  withStatus,
} from './plan-logic';
import { samplePost } from './sample-post';

const TODAY = '2026-12-28';
const view = (q: string) =>
  parsePlanView(Object.fromEntries(new URLSearchParams(q.replace(/^.*\?/, ''))), TODAY);

describe('the view in the address', () => {
  it('starts on this month, all plans, as a table', () => {
    expect(view('')).toMatchObject({ month: '2026-12', scope: 'all', view: 'table', page: 1 });
  });
  it.each([
    'month=2026-13',
    'month=abc',
    'scope=1%27',
    'status=nope',
    'page=-1',
    'page=1.5',
    'sort=x',
  ])('drops what it does not know: %s', (q) => expect(view(q)).toEqual(view('')));
  it('survives a round trip', () => {
    const q =
      'month=2027-01&scope=company&status=ready&channel=x&type=reel&q=عرض %26&sort=views&view=calendar&page=2';
    expect(view(planHref(view(q)))).toEqual(view(q));
  });
  it('looks for late posts in every month', () => {
    expect(planQuery(view('late=true'))).toMatchObject({ late: 'true' });
    expect(planQuery(view('late=true'))).not.toHaveProperty('month');
    expect(planQuery(view('month=2026-11'))).toMatchObject({ month: '2026-11' });
  });
  it('moves over the end of a year', () => {
    expect(shiftMonthKey('2026-12', 1)).toBe('2027-01');
    expect(shiftMonthKey('2027-01', -1)).toBe('2026-12');
  });
});

describe('numbers typed by hand', () => {
  it.each([
    ['', null],
    [' ', null],
    ['1200', 1200],
    ['1,200', 1200],
    ['١٢٠٠', 1200],
    ['٣٬٤٥٠', 3450],
    ['-5', undefined],
    ['1.5', undefined],
    ['abc', undefined],
    ['99999999999', undefined],
  ])('%j', (text, n) => expect(parseCount(text)).toBe(n));
});

describe('a post being edited', () => {
  const post: PlanPost = samplePost({
    status: 'scheduled',
    channels: [{ channel: 'instagram' }, { channel: 'x', caption: 'short' }],
  });
  it('sends only what changed', () => {
    const d = draftOf(post);
    expect(draftPatch(d, d)).toEqual({});
    expect(draftPatch({ ...d, notes: ' new ' }, d)).toEqual({ notes: 'new' });
    expect(draftPatch({ ...d, projectId: '' }, { ...d, projectId: 'p' })).toEqual({
      projectId: null,
    });
  });
  it('status and platform marks follow each other', () => {
    const d = draftOf(post);
    const out = withStatus(d, 'published');
    expect(out.channels.map((c) => c.state)).toEqual(['published', 'published']);
    const one = withChannels(
      d,
      d.channels.map((c, i) => (i ? c : { ...c, state: 'published' as const })),
    );
    expect(one.status).toBe('scheduled');
    expect(partlyOut(one.channels)).toBe(1);
    expect(partlyOut(out.channels)).toBeNull();
  });
  it('a platform added to a published post makes it not finished', () => {
    const next = togglePlatform(withStatus(draftOf(post), 'published'), 'facebook');
    expect(next.channels.map((c) => c.channel)).toEqual(['instagram', 'facebook', 'x']);
    expect(next.status).toBe('scheduled');
  });
  it('names what is wrong', () => {
    const d = emptyDraft(TODAY);
    expect(draftProblems(d)).toEqual([]);
    expect(draftProblems({ ...d, status: 'published' })).toEqual(['heading', 'platform']);
    expect(draftProblems({ ...d, plannedDate: '' })).toEqual(['date']);
    for (const designUrl of [
      'javascript:alert(1)',
      'a b.com',
      'data:text/html,x',
      'http://',
      'word',
    ])
      expect(draftProblems({ ...d, designUrl }), designUrl).toEqual(['designUrl']);
    for (const designUrl of ['www.canva.com/x', 'https://drive.google.com/a?b=c', ' https://a.co '])
      expect(draftProblems({ ...d, designUrl }), designUrl).toEqual([]);
    const x = togglePlatform(d, 'x');
    expect(
      draftProblems({ ...x, channels: [{ ...x.channels[0]!, url: 'no link', views: '1.5' }] }),
    ).toEqual(['url:x', 'count:x']);
  });
});
