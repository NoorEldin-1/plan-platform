import { describe, expect, it } from 'vitest';
import {
  applyOneOs,
  instantOf,
  oneOsConnectBody,
  oneOsPayload,
  oneOsPost,
  oneOsSlot,
  type OneOsResult,
  type OneOsSource,
} from './one-os.js';

const post: OneOsSource = {
  id: 'p1',
  plannedDate: '2027-01-10',
  plannedTime: '18:30',
  type: 'reel',
  heading: 'Winter',
  caption: 'Hello',
  hashtags: '#a',
  imageBrief: '',
  designUrl: null,
  channels: [
    { channel: 'x', caption: 'Short' },
    { channel: 'instagram', caption: null },
  ],
};
const channel = (over: Partial<OneOsResult['channels'][number]> = {}) => ({
  channel: 'x' as const,
  state: 'pending' as const,
  url: null,
  error: null,
  publishedAt: null,
  views: null,
  engagement: null,
  ...over,
});
const now = (...channels: OneOsResult['channels']): OneOsResult => ({
  status: 'sent',
  externalUrl: null,
  designUrl: null,
  channels,
});
const remote = (over: object) =>
  oneOsPost.parse({ id: '9', status: 'draft', updated_at: '2027-01-01T00:00:00Z', ...over });

describe('the time of a post', () => {
  it.each([
    ['2027-01-10', '18:30', 'Africa/Cairo', '2027-01-10T16:30:00.000Z'],
    ['2027-07-10', '18:30', 'Africa/Cairo', '2027-07-10T15:30:00.000Z'],
    ['2027-01-10', '00:15', 'Asia/Dubai', '2027-01-09T20:15:00.000Z'],
    ['2027-03-14', '03:30', 'America/New_York', '2027-03-14T07:30:00.000Z'],
    ['2027-01-10', '18:30', 'UTC', '2027-01-10T18:30:00.000Z'],
  ])('%s %s in %s', (d, t, zone, iso) => expect(instantOf(d, t, zone).toISOString()).toBe(iso));
});

describe('a post for One OS', () => {
  it('carries the own text of a platform and is the same text for the same post', () => {
    const a = oneOsPayload(post, 'Africa/Cairo');
    expect(a.channels).toEqual([
      { channel: 'instagram', text: null },
      { channel: 'x', text: 'Short' },
    ]);
    expect(a.scheduled_at).toBe('2027-01-10T16:30:00.000Z');
    const b = oneOsPayload({ ...post, channels: [...post.channels].reverse() }, 'Africa/Cairo');
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });
  it('has no time when none was chosen', () =>
    expect(oneOsPayload({ ...post, plannedTime: null }, 'UTC').scheduled_at).toBeNull());
});

describe('what One OS answers', () => {
  it('schedules, publishes one platform after the other, and fails', () => {
    const two = now(channel(), channel({ channel: 'instagram' }));
    expect(applyOneOs(two, remote({})).status).toBe('sent');
    expect(applyOneOs(two, remote({ status: 'scheduled' })).status).toBe('scheduled');
    const half = applyOneOs(
      two,
      remote({
        status: 'publishing',
        channels: [
          {
            channel: 'x',
            status: 'published',
            url: 'https://x.com/1',
            published_at: '2027-01-10T16:31:00Z',
            views: 5,
          },
          { channel: 'instagram', status: 'pending' },
          { channel: 'pinterest', status: 'published' },
        ],
      }),
    );
    expect(half.status).toBe('scheduled');
    expect(half.channels).toHaveLength(2);
    expect(half.channels[0]).toMatchObject({
      state: 'published',
      url: 'https://x.com/1',
      views: 5,
    });
    const bad = applyOneOs(
      two,
      remote({ status: 'failed', channels: [{ channel: 'x', status: 'failed', error: 'No' }] }),
    );
    expect(bad).toMatchObject({ status: 'failed', channels: [{ error: 'No' }, {}] });
  });
  it('speaks for every platform when none is listed', () =>
    expect(applyOneOs(now(channel()), remote({ status: 'published' })).status).toBe('published'));
  it('never takes back what is out, nor a link or number it does not mention', () => {
    const out = now(channel({ state: 'published', url: 'https://x.com/1', views: 9 }));
    const after = applyOneOs(
      out,
      remote({ status: 'scheduled', channels: [{ channel: 'x', status: 'pending' }] }),
    );
    expect(after).toMatchObject({
      status: 'published',
      channels: [{ url: 'https://x.com/1', views: 9 }],
    });
  });
  it('gives the slot of a scheduled post on the wall clock of the organization', () => {
    const at = { scheduled_at: '2027-01-10T22:30:00Z' };
    expect(oneOsSlot(remote({ ...at, status: 'scheduled' }), 'Africa/Cairo')).toEqual({
      plannedDate: '2027-01-11',
      plannedTime: '00:30',
    });
    expect(oneOsSlot(remote({ ...at, status: 'draft' }), 'Africa/Cairo')).toBeNull();
    expect(oneOsSlot(remote({ status: 'scheduled' }), 'Africa/Cairo')).toBeNull();
  });
  it('gives a design link only to a post without one', () => {
    const r = remote({ design_url: 'https://one.example/a.png' });
    expect(applyOneOs(now(), r).designUrl).toBe('https://one.example/a.png');
    expect(applyOneOs({ ...now(), designUrl: 'https://mine.example' }, r).designUrl).toBe(
      'https://mine.example',
    );
  });
  it('drops links and numbers that make no sense, keeps the rest', () => {
    const r = remote({
      url: 'javascript:alert(1)',
      channels: [{ channel: 'x', status: 'published', url: 'nope', views: -1 }],
    });
    expect(r.url).toBeNull();
    expect(r.channels[0]).toMatchObject({ status: 'published', url: null, views: null });
  });
  it('leaves out characters the database cannot hold', () => {
    const p = remote({
      url: 'https://one.example/a\u0000',
      channels: [{ channel: 'x', status: 'failed', error: 'No\u0000 room' }],
    });
    expect(p.url).toBeNull();
    expect(p.channels[0]!.error).toBe('No  room');
    expect(() => remote({ id: '9\u0000' })).toThrow();
  });
  it('is refused without an id or with an unknown status', () => {
    expect(oneOsPost.safeParse({ status: 'draft' }).success).toBe(false);
    expect(
      oneOsPost.safeParse({ id: '1', status: 'odd', updated_at: '2027-01-01T00:00:00Z' }).success,
    ).toBe(false);
  });
  it('a key is one word', () => {
    expect(oneOsConnectBody.parse({ apiKey: ' sk_test_12345 ' }).apiKey).toBe('sk_test_12345');
    expect(oneOsConnectBody.safeParse({ apiKey: 'two words here' }).success).toBe(false);
    expect(oneOsConnectBody.safeParse({ apiKey: 'a\r\nX-Evil: 1' }).success).toBe(false);
  });
});
