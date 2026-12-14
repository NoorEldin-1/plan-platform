import { describe, expect, it } from 'vitest';
import { CAPABILITY_MATRIX } from '../capabilities.js';
import { ProviderError, type InboxEvent, type MetricPoint, type Page } from '../types.js';
import { FakeNet, type Route } from './fake-net.js';
import { GoogleBusinessAdapter } from './google-business.js';
import { LinkedInAdapter } from './linkedin.js';
import { PinterestAdapter } from './pinterest.js';
import { ThreadsAdapter } from './threads.js';
import { TikTokAdapter } from './tiktok.js';
import { XAdapter } from './x.js';

// Analytics and inbox reads of the providers that offered neither (LinkedIn, TikTok, Google Business) and the inbox of
// X, Threads and Pinterest. Responses are hand-built from each provider's public documentation (no live recording is
// possible without credentials), so passing proves the adapter's mapping and failure handling, not the provider.
const O = { clientId: 'id', clientSecret: 'secret', sleep: async () => {} };
const json = (j: unknown, extra: object = {}): Route['reply'] => ({ json: j, ...extra });
const rejects = async (p: Promise<unknown>): Promise<ProviderError> => {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ProviderError);
  return e as ProviderError;
};
const byMetric = (items: MetricPoint[]) =>
  Object.fromEntries(items.map((i) => [`${i.providerPostId}:${i.metric}`, i.value]));

describe('LinkedIn', () => {
  const acls: Route = {
    name: 'acls',
    match: /^GET https:\/\/api\.linkedin\.com\/rest\/organizationAcls\?/,
    reply: json({ elements: [{ organization: 'urn:li:organization:5' }] }),
  };
  const make = (routes: Route[]) => {
    const net = new FakeNet(routes);
    return { net, a: new LinkedInAdapter({ ...O, fetchImpl: net.fetch }) };
  };

  it('requests the organization scopes only when Community Management is enabled', () => {
    expect(make([]).a.defaultScopes).not.toContain('r_organization_social');
    const a = new LinkedInAdapter({
      ...O,
      extra: { communityManagement: 'true' },
      fetchImpl: new FakeNet([]).fetch,
    });
    expect(a.defaultScopes).toEqual(
      expect.arrayContaining(['r_organization_social', 'r_organization_admin', 'w_member_social']),
    );
  });

  it('maps organization share statistics and pages by offset', async () => {
    const { net, a } = make([
      acls,
      {
        name: 'stats',
        match: /organizationalEntityShareStatistics\?/,
        reply: json({
          paging: { start: 0, count: 25, total: 2 },
          elements: [
            {
              share: 'urn:li:share:1',
              totalShareStatistics: {
                impressionCount: 100,
                uniqueImpressionsCount: 80,
                clickCount: 5,
                likeCount: 3,
                commentCount: 1,
                shareCount: 2,
                engagement: 0.1,
              },
            },
          ],
        }),
      },
    ]);
    const page = await a.fetchMetrics('AT');
    expect(byMetric(page.items)).toEqual({
      'urn:li:share:1:impressions': 100,
      'urn:li:share:1:reach': 80,
      'urn:li:share:1:clicks': 5,
      'urn:li:share:1:likes': 3,
      'urn:li:share:1:comments': 1,
      'urn:li:share:1:shares': 2,
    });
    expect(page.nextCursor).toBe('1');
    expect(net.called('stats')[0]!.url).toContain('start=0');
    expect(net.called('stats')[0]!.headers['linkedin-version']).toBeTruthy();
    const second = await a.fetchMetrics('AT', '1');
    expect(net.called('stats')[1]!.url).toContain('start=1');
    expect(second.items.length).toBeGreaterThan(0);
  });

  it('a member without an administered page has no analytics (unsupported, not empty)', async () => {
    const { a } = make([{ ...acls, reply: json({ elements: [] }) }]);
    expect((await rejects(a.fetchMetrics('AT'))).kind).toBe('unsupported');
  });

  it('reads comments on recent posts of the page', async () => {
    const { net, a } = make([
      acls,
      {
        name: 'posts',
        match: /\/rest\/posts\?/,
        reply: json({ elements: [{ id: 'urn:li:share:1' }], paging: { total: 1 } }),
      },
      {
        name: 'comments',
        match: /\/rest\/socialActions\/urn%3Ali%3Ashare%3A1\/comments/,
        reply: json({
          elements: [
            {
              $URN: 'urn:li:comment:(urn:li:share:1,77)',
              actor: 'urn:li:person:9',
              message: { text: 'Nice' },
              created: { time: 1_700_000_000_000 },
            },
            { actor: 'urn:li:person:9', message: { text: 'no id: skipped' } },
          ],
        }),
      },
    ]);
    const page = await a.fetchInbox('AT');
    expect(page).toEqual({
      items: [
        {
          id: 'urn:li:comment:(urn:li:share:1,77)',
          kind: 'comment',
          from: 'urn:li:person:9',
          text: 'Nice',
          at: new Date(1_700_000_000_000).toISOString(),
        },
      ],
    });
    expect(new URL(net.called('posts')[0]!.url).searchParams.get('author')).toBe(
      'urn:li:organization:5',
    );
  });

  it('maps a revoked token and a rate limit on a read', async () => {
    const { net, a } = make([acls]);
    net.override('acls', { status: 401, json: {} });
    expect((await rejects(a.fetchMetrics('AT'))).kind).toBe('revoked');
    net.override('acls', { status: 429, json: {}, headers: { 'retry-after': '12' } });
    const e = await rejects(a.fetchInbox('AT'));
    expect(e.kind).toBe('rate_limited');
    expect(e.retryAfterMs).toBe(12_000);
  });
});

describe('TikTok', () => {
  const videos: Route = {
    name: 'videos',
    match: /^POST https:\/\/open\.tiktokapis\.com\/v2\/video\/list\//,
    reply: json({
      data: {
        videos: [{ id: 'v1', view_count: 10, like_count: 2, comment_count: 1, share_count: 0 }],
        cursor: 1700,
        has_more: true,
      },
      error: { code: 'ok' },
    }),
  };
  const make = (routes: Route[]) => {
    const net = new FakeNet(routes);
    return { net, a: new TikTokAdapter({ ...O, fetchImpl: net.fetch }) };
  };

  it('maps video statistics and carries the cursor', async () => {
    const { net, a } = make([videos]);
    const page = await a.fetchMetrics('AT');
    expect(byMetric(page.items)).toEqual({
      'v1:views': 10,
      'v1:likes': 2,
      'v1:comments': 1,
      'v1:shares': 0,
    });
    expect(page.nextCursor).toBe('1700');
    await a.fetchMetrics('AT', '1700');
    expect(JSON.parse(net.called('videos')[1]!.body as string).cursor).toBe(1700);
  });

  it('maps comment events of the business API', async () => {
    const { net, a } = make([
      {
        name: 'me',
        match: /\/v2\/user\/info\//,
        reply: json({ data: { user: { open_id: 'o1' } } }),
      },
      videos,
      {
        name: 'comments',
        match:
          /^GET https:\/\/business-api\.tiktok\.com\/open_api\/v1\.3\/business\/comment\/list\//,
        reply: json({
          data: {
            comments: [
              { comment_id: 'c1', username: 'fan', text: 'wow', create_time: 1_700_000_000 },
            ],
          },
        }),
      },
    ]);
    const page = await a.fetchInbox('AT');
    expect(page.items).toEqual<InboxEvent[]>([
      {
        id: 'c1',
        kind: 'comment',
        from: 'fan',
        text: 'wow',
        at: new Date(1_700_000_000_000).toISOString(),
      },
    ]);
    expect(net.called('comments')[0]!.headers['access-token']).toBe('AT');
    expect(page.nextCursor).toBe('1700');
  });

  it('a creator account (business API refuses) is unsupported, not an empty inbox', async () => {
    const { net, a } = make([
      {
        name: 'me',
        match: /\/v2\/user\/info\//,
        reply: json({ data: { user: { open_id: 'o1' } } }),
      },
      videos,
      { name: 'comments', match: /business\/comment\/list/, reply: { status: 403, json: {} } },
    ]);
    expect(net.calls.length).toBe(0);
    expect((await rejects(a.fetchInbox('AT'))).kind).toBe('unsupported');
  });
});

describe('Google Business Profile', () => {
  const routes: Route[] = [
    {
      name: 'accounts',
      match: /^GET https:\/\/mybusinessaccountmanagement\.googleapis\.com\/v1\/accounts$/,
      reply: json({ accounts: [{ name: 'accounts/1' }] }),
    },
    {
      name: 'locations',
      match: /\/v1\/accounts\/1\/locations\?/,
      reply: json({ locations: [{ name: 'locations/2', title: 'Shop' }] }),
    },
    {
      name: 'posts',
      match:
        /^GET https:\/\/mybusiness\.googleapis\.com\/v4\/accounts\/1\/locations\/2\/localPosts\?/,
      reply: json({
        localPosts: [{ name: 'accounts/1/locations/2/localPosts/9' }],
        nextPageToken: 'n2',
      }),
    },
    {
      name: 'insights',
      match: /^POST .*\/localPosts:reportInsights$/,
      reply: json({
        localPostMetrics: [
          {
            localPostName: 'accounts/1/locations/2/localPosts/9',
            metricValues: [
              { metric: 'LOCAL_POST_VIEWS_SEARCH', totalValue: { value: '40' } },
              { metric: 'LOCAL_POST_ACTIONS_CALL_TO_ACTION', totalValue: { value: '3' } },
            ],
          },
        ],
      }),
    },
    {
      name: 'reviews',
      match: /\/v4\/accounts\/1\/locations\/2\/reviews\?/,
      reply: json({
        reviews: [
          {
            reviewId: 'r1',
            reviewer: { displayName: 'Sam' },
            starRating: 'FIVE',
            comment: 'Great',
            updateTime: '2026-01-02T00:00:00Z',
          },
          {
            reviewId: 'r2',
            reviewer: { displayName: 'Lee' },
            starRating: 'FOUR',
            updateTime: '2026-01-03T00:00:00Z',
          },
        ],
        nextPageToken: 'p2',
      }),
    },
  ];
  const make = () => {
    const net = new FakeNet(routes);
    return { net, a: new GoogleBusinessAdapter({ ...O, fetchImpl: net.fetch }) };
  };

  it('reads local post insights for the posts on the page', async () => {
    const { net, a } = make();
    const page: Page<MetricPoint> = await a.fetchMetrics('AT');
    expect(byMetric(page.items)).toEqual({
      'accounts/1/locations/2/localPosts/9:local_post_views_search': 40,
      'accounts/1/locations/2/localPosts/9:local_post_actions_call_to_action': 3,
    });
    expect(page.nextCursor).toBe('n2');
    expect(JSON.parse(net.called('insights')[0]!.body as string).localPostNames).toEqual([
      'accounts/1/locations/2/localPosts/9',
    ]);
    expect(net.called('insights')[0]!.headers.authorization).toBe('Bearer AT');
  });

  it('maps reviews to inbox events and falls back to the star rating', async () => {
    const { a } = make();
    const page = await a.fetchInbox('AT');
    expect(page.items.map((i) => [i.id, i.from, i.text])).toEqual([
      ['r1', 'Sam', 'Great'],
      ['r2', 'Lee', 'FOUR'],
    ]);
    expect(page.nextCursor).toBe('p2');
  });

  it('maps a revoked grant', async () => {
    const { net, a } = make();
    net.override('accounts', { status: 401, json: { error: { status: 'UNAUTHENTICATED' } } });
    expect((await rejects(a.fetchInbox('AT'))).kind).toBe('revoked');
  });
});

describe('X mentions', () => {
  const routes: Route[] = [
    { name: 'me', match: /\/2\/users\/me$/, reply: json({ data: { id: 'u1' } }) },
    {
      name: 'mentions',
      match: /\/2\/users\/u1\/mentions\?/,
      reply: json({
        data: [
          { id: 't1', author_id: 'a1', text: '@us hello', created_at: '2026-01-02T00:00:00.000Z' },
        ],
        includes: { users: [{ id: 'a1', username: 'fan' }] },
        meta: { next_token: 'tok' },
      }),
    },
  ];
  it('maps mentions with the author handle and paginates', async () => {
    const net = new FakeNet(routes);
    const a = new XAdapter({ ...O, fetchImpl: net.fetch });
    const page = await a.fetchInbox('AT');
    expect(page).toEqual({
      items: [
        {
          id: 't1',
          kind: 'mention',
          from: '@fan',
          text: '@us hello',
          at: '2026-01-02T00:00:00.000Z',
        },
      ],
      nextCursor: 'tok',
    });
    await a.fetchInbox('AT', 'tok');
    expect(net.called('mentions')[1]!.url).toContain('pagination_token=tok');
  });
  it('treats exhausted credits as a rate limit', async () => {
    const net = new FakeNet(routes).override('me', { status: 402 });
    const e = await rejects(new XAdapter({ ...O, fetchImpl: net.fetch }).fetchInbox('AT'));
    expect(e.kind).toBe('rate_limited');
  });
});

describe('Threads replies', () => {
  it('reads replies of each recent thread', async () => {
    const net = new FakeNet([
      {
        name: 'threads',
        match: /\/me\/threads\?/,
        reply: json({ data: [{ id: 'p1' }], paging: { next: 'x', cursors: { after: 'c2' } } }),
      },
      {
        name: 'replies',
        match: /\/p1\/replies\?/,
        reply: json({
          data: [{ id: 'r1', text: 'hey', username: 'fan', timestamp: '2026-01-02T00:00:00+0000' }],
        }),
      },
    ]);
    const page = await new ThreadsAdapter({ ...O, fetchImpl: net.fetch }).fetchInbox('AT');
    expect(page).toEqual({
      items: [
        { id: 'r1', kind: 'comment', from: 'fan', text: 'hey', at: '2026-01-02T00:00:00+0000' },
      ],
      nextCursor: 'c2',
    });
  });
});

describe('Pinterest comments', () => {
  const pins: Route = {
    name: 'pins',
    match: /\/v5\/pins\?/,
    reply: json({ items: [{ id: 'pin1' }], bookmark: 'bm' }),
  };
  it('reads comments of each recent pin', async () => {
    const net = new FakeNet([
      pins,
      {
        name: 'comments',
        match: /\/v5\/pins\/pin1\/comments/,
        reply: json({
          items: [
            {
              id: 'c1',
              text: 'lovely',
              user: { username: 'fan' },
              created_at: '2026-01-02T00:00:00',
            },
          ],
        }),
      },
    ]);
    const page = await new PinterestAdapter({ ...O, fetchImpl: net.fetch }).fetchInbox('AT');
    expect(page.items).toEqual([
      { id: 'c1', kind: 'comment', from: 'fan', text: 'lovely', at: '2026-01-02T00:00:00' },
    ]);
    expect(page.nextCursor).toBe('bm');
  });
  it('an app without comment access is unsupported, never an empty inbox', async () => {
    const net = new FakeNet([
      pins,
      { name: 'comments', match: /comments/, reply: { status: 404, json: {} } },
    ]);
    const e = await rejects(new PinterestAdapter({ ...O, fetchImpl: net.fetch }).fetchInbox('AT'));
    expect(e.kind).toBe('unsupported');
  });
});

describe('capability matrix for the new reads', () => {
  const state = (
    provider: string,
    accountType: string,
    key: 'analytics' | 'comments' | 'messages',
  ) =>
    CAPABILITY_MATRIX.find((p) => p.provider === provider)?.accountTypes.find(
      (a) => a.accountType === accountType,
    )?.capabilities[key];
  it('plans what is implemented and never marks a real provider verified', () => {
    expect(state('linkedin', 'organization', 'analytics')).toBe('not_verified');
    expect(state('linkedin', 'organization', 'comments')).toBe('not_verified');
    expect(state('tiktok', 'business', 'comments')).toBe('not_verified');
    expect(state('google_business', 'location', 'analytics')).toBe('not_verified');
    expect(state('x', 'profile', 'comments')).toBe('not_verified');
    expect(state('threads', 'profile', 'comments')).toBe('not_verified');
    expect(state('pinterest', 'business', 'comments')).toBe('not_verified');
    expect(state('pinterest', 'business', 'messages')).toBe('unsupported');
  });
});
