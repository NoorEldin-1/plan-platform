import { describe, expect, it } from 'vitest';
import { FakeNet, type Route } from './fake-net.js';
import { FacebookAdapter } from './facebook.js';
import { GoogleBusinessAdapter } from './google-business.js';
import { InstagramAdapter } from './instagram.js';
import { LinkedInAdapter } from './linkedin.js';
import { PinterestAdapter } from './pinterest.js';
import { ThreadsAdapter } from './threads.js';
import { TikTokAdapter } from './tiktok.js';
import { YouTubeAdapter } from './youtube.js';
import { loadRealAdapters } from './registry.js';
import { SPECS } from './specs.js';

const O = { clientId: 'id', clientSecret: 'secret', sleep: async () => {} };
const spec = (id: string) => SPECS.find((s) => s.id === id)!;
const big = (n: number): Route => ({
  name: 'download',
  match: /^GET https:\/\/media\.example\.test\/v\.mp4/,
  reply: { bytes: new Uint8Array(n).fill(7) },
});
const video = (size?: number) => ({
  idempotencyKey: 'k',
  text: 'Title\nBody',
  media: [
    {
      kind: 'video' as const,
      url: 'https://media.example.test/v.mp4',
      mimeType: 'video/mp4',
      ...(size ? { sizeBytes: size } : {}),
    },
  ],
});

describe('uncertain after the create call (I1)', () => {
  it('Graph code 1/2 on the final call is uncertain, and on an early step is retryable', async () => {
    const s = spec('facebook');
    const err = { status: 500, json: { error: { code: 2, message: 'temporary' } } };
    const net = new FakeNet(s.routes).override('feed', err);
    const a = new FacebookAdapter({ ...O, fetchImpl: net.fetch });
    expect((await a.publish('AT', s.req)).status).toBe('uncertain');
    const net2 = new FakeNet(s.routes).override('me', err);
    const out = await new FacebookAdapter({ ...O, fetchImpl: net2.fetch }).publish('AT', s.req);
    expect(out.status).toBe('transient_failure');
  });
});

describe('reconcile of an already published container (I2)', () => {
  it('Instagram and Threads return published, not unknown', async () => {
    const ig = new InstagramAdapter({
      ...O,
      fetchImpl: new FakeNet([
        { name: 's', match: /./, reply: { json: { status_code: 'PUBLISHED' } } },
      ]).fetch,
    });
    expect(await ig.reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' })).toEqual({
      status: 'published',
      metricsLinkPending: true,
    });
    const th = new ThreadsAdapter({
      ...O,
      fetchImpl: new FakeNet([{ name: 's', match: /./, reply: { json: { status: 'PUBLISHED' } } }])
        .fetch,
    });
    expect(await th.reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' })).toEqual({
      status: 'published',
      metricsLinkPending: true,
    });
  });

  const at = new Date('2026-12-01T10:00:00Z');
  const listing = (key: string, items: object[]): Route[] => [
    {
      name: 'status',
      match: /\/c1\?/,
      reply: { json: { status_code: 'PUBLISHED', status: 'PUBLISHED' } },
    },
    { name: 'list', match: /\/me\/(media|threads)\?/, reply: { json: { data: items } } },
  ];
  const q = { idempotencyKey: 'k', providerJobId: 'c1', text: 'Hello', attemptedAt: at };

  it('links the real media id when exactly one recent post matches', async () => {
    const items = [
      { id: 'm1', caption: 'Hello', text: 'Hello', timestamp: '2026-12-01T10:00:20Z' },
      { id: 'm0', caption: 'Other', text: 'Other', timestamp: '2026-12-01T10:00:10Z' },
      { id: 'old', caption: 'Hello', text: 'Hello', timestamp: '2026-11-01T10:00:00Z' },
    ];
    const ig = new InstagramAdapter({ ...O, fetchImpl: new FakeNet(listing('c', items)).fetch });
    expect(await ig.reconcile('AT', q)).toEqual({ status: 'published', providerPostId: 'm1' });
    const th = new ThreadsAdapter({ ...O, fetchImpl: new FakeNet(listing('t', items)).fetch });
    expect(await th.reconcile('AT', q)).toEqual({ status: 'published', providerPostId: 'm1' });
  });
  it('never guesses between several matches or without an attempt time', async () => {
    const dup = [
      { id: 'a', caption: 'Hello', timestamp: '2026-12-01T10:00:20Z' },
      { id: 'b', caption: 'Hello', timestamp: '2026-12-01T10:00:30Z' },
    ];
    const ig = new InstagramAdapter({ ...O, fetchImpl: new FakeNet(listing('c', dup)).fetch });
    expect(await ig.reconcile('AT', q)).toEqual({ status: 'published', metricsLinkPending: true });
    const one = new InstagramAdapter({
      ...O,
      fetchImpl: new FakeNet(listing('c', [dup[0]!])).fetch,
    });
    expect(await one.reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' })).toEqual({
      status: 'published',
      metricsLinkPending: true,
    });
  });
  it('time alone never links, even with a single post in the window', async () => {
    const only = [
      { id: 'manual', caption: 'Manual', text: 'Manual', timestamp: '2026-12-01T10:00:20Z' },
    ];
    for (const A of [InstagramAdapter, ThreadsAdapter]) {
      const a = new A({ ...O, fetchImpl: new FakeNet(listing('c', only)).fetch });
      expect(
        await a.reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1', attemptedAt: at }),
      ).toEqual({ status: 'published', metricsLinkPending: true });
      // different text: also no link
      expect(await a.reconcile('AT', q)).toEqual({ status: 'published', metricsLinkPending: true });
    }
  });
  it('an empty caption never links', async () => {
    const blank = [{ id: 'x', caption: '', text: '', timestamp: '2026-12-01T10:00:20Z' }];
    for (const A of [InstagramAdapter, ThreadsAdapter]) {
      const a = new A({ ...O, fetchImpl: new FakeNet(listing('c', blank)).fetch });
      for (const text of ['', '  \n ']) {
        expect(await a.reconcile('AT', { ...q, text })).toEqual({
          status: 'published',
          metricsLinkPending: true,
        });
      }
    }
  });
  it('a post outside the window does not link, and the window is configurable', async () => {
    const late = [{ id: 'm', caption: 'Hello', text: 'Hello', timestamp: '2026-12-01T12:00:00Z' }];
    const a = new InstagramAdapter({ ...O, fetchImpl: new FakeNet(listing('c', late)).fetch });
    expect(await a.reconcile('AT', q)).toEqual({ status: 'published', metricsLinkPending: true });
    const wide = new InstagramAdapter({
      ...O,
      extra: { reconcileWindowMs: String(3 * 3_600_000) },
      fetchImpl: new FakeNet(listing('c', late)).fetch,
    });
    expect(await wide.reconcile('AT', q)).toEqual({ status: 'published', providerPostId: 'm' });
  });
  it('a failing listing still reports published without an id', async () => {
    const net = new FakeNet(listing('c', [])).override('list', { status: 500 });
    const ig = new InstagramAdapter({ ...O, fetchImpl: net.fetch });
    expect(await ig.reconcile('AT', q)).toEqual({ status: 'published', metricsLinkPending: true });
  });
});

describe('buffered media cap', () => {
  it('refuses a buffered image above the lower cap but allows it when raised', async () => {
    const s = spec('linkedin');
    const routes: Route[] = [
      {
        name: 'dl',
        match: /^GET https:\/\/media\.example\.test\//,
        reply: { bytes: new Uint8Array(100) },
      },
      {
        name: 'init',
        match: /images\?action=initializeUpload/,
        reply: {
          json: { value: { uploadUrl: 'https://up.example.test/i', image: 'urn:li:image:1' } },
        },
      },
      { name: 'put', match: /^PUT https:\/\/up\.example\.test\/i/, reply: {} },
      ...s.routes,
    ];
    const req = {
      idempotencyKey: 'k',
      text: 't',
      media: [
        { kind: 'image' as const, url: 'https://media.example.test/a.jpg', mimeType: 'image/jpeg' },
      ],
    };
    const low = new LinkedInAdapter({
      ...O,
      maxBufferedBytes: 50,
      fetchImpl: new FakeNet(routes).fetch,
    });
    expect(await low.publish('AT', req)).toMatchObject({ status: 'invalid_content' });
    const ok = new LinkedInAdapter({
      ...O,
      maxBufferedBytes: 500,
      fetchImpl: new FakeNet(routes).fetch,
    });
    expect((await ok.publish('AT', req)).status).toBe('published');
  });
});

describe('YouTube resumable upload (I3)', () => {
  const chunk = 262144;
  const mk = (
    replies: {
      status?: number;
      json?: unknown;
      headers?: Record<string, string>;
      network?: true;
    }[],
  ) => {
    const puts: { range: string; len: string }[] = [];
    const routes = spec('youtube').routes.filter((r) => r.name !== 'upload');
    const base = new FakeNet(routes);
    let i = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : (input as Request).url;
      if (init?.method === 'PUT' && url.startsWith('https://upload.example.test/')) {
        const h = new Headers(init.headers);
        puts.push({ range: h.get('content-range') ?? '', len: h.get('content-length') ?? '' });
        const r = replies[i++]!;
        if (r.network) throw new TypeError('fetch failed');
        return new Response(r.json ? JSON.stringify(r.json) : null, {
          status: r.status ?? 200,
          headers: r.headers,
        });
      }
      return base.fetch(input, init);
    };
    const net = new FakeNet([...routes.filter((r) => r.name !== 'download'), big(chunk * 2 + 10)]);
    const a = new YouTubeAdapter({
      ...O,
      extra: { uploadChunkBytes: String(chunk) },
      fetchImpl: async (input, init) => {
        const url = typeof input === 'string' ? input : (input as Request).url;
        if (url.startsWith('https://media.example.test')) return net.fetch(input, init);
        return fetchImpl(input, init);
      },
    });
    return { a, puts };
  };

  it('uploads in chunks with Content-Range', async () => {
    const { a, puts } = mk([
      { status: 308 },
      { status: 308 },
      { status: 200, json: { id: 'vid1' } },
    ]);
    const out = await a.publish('AT', video());
    expect(out).toMatchObject({ status: 'published', providerPostId: 'vid1' });
    expect(puts.map((p) => p.range)).toEqual([
      `bytes 0-${chunk - 1}/${chunk * 2 + 10}`,
      `bytes ${chunk}-${chunk * 2 - 1}/${chunk * 2 + 10}`,
      `bytes ${chunk * 2}-${chunk * 2 + 9}/${chunk * 2 + 10}`,
    ]);
  });
  it('asks the session after a dropped chunk and resumes from what landed', async () => {
    const { a, puts } = mk([
      { network: true },
      { status: 308, headers: { range: `bytes=0-${chunk / 2 - 1}` } },
      { status: 308 },
      { status: 308 },
      { status: 200, json: { id: 'vid2' } },
    ]);
    const out = await a.publish('AT', video());
    expect(out).toMatchObject({ status: 'published', providerPostId: 'vid2' });
    expect(puts[1]!.range).toBe(`bytes */${chunk * 2 + 10}`);
    expect(puts[2]!.range).toBe(`bytes ${chunk / 2}-${chunk - 1}/${chunk * 2 + 10}`);
  });
  it('a finished upload found by the status query is published', async () => {
    const { a } = mk([{ network: true }, { status: 200, json: { id: 'vid3' } }]);
    expect(await a.publish('AT', video())).toMatchObject({
      status: 'published',
      providerPostId: 'vid3',
    });
  });
  it('is uncertain when the session cannot be queried', async () => {
    const { a } = mk([{ network: true }, { status: 404 }]);
    expect((await a.publish('AT', video())).status).toBe('uncertain');
  });
  it('rejects media above the configured limit', async () => {
    const s = spec('youtube');
    const net = new FakeNet([...s.routes.filter((r) => r.name !== 'download'), big(100)]);
    const a = new YouTubeAdapter({ ...O, maxMediaBytes: 50, fetchImpl: net.fetch });
    expect(await a.publish('AT', video())).toMatchObject({ status: 'invalid_content' });
  });
  it('registry reads limits from env', () => {
    const m = loadRealAdapters({
      SOCIAL_YOUTUBE_CLIENT_ID: 'a',
      SOCIAL_YOUTUBE_CLIENT_SECRET: 'b',
      SOCIAL_YOUTUBE_MAX_MEDIA_BYTES: '10',
    });
    expect(m.has('youtube')).toBe(true);
    expect(() =>
      loadRealAdapters({
        SOCIAL_X_CLIENT_ID: 'a',
        SOCIAL_X_CLIENT_SECRET: 'b',
        SOCIAL_X_UPLOAD_TIMEOUT_MS: 'abc',
      }),
    ).toThrow(/positive integer/);
  });
});

describe('LinkedIn video streams in the parts LinkedIn asks for (I3)', () => {
  it('uploads each part and finalizes', async () => {
    const parts: string[] = [];
    const routes: Route[] = [
      big(10),
      ...spec('linkedin').routes.filter((r) => r.name !== 'download'),
      {
        name: 'vinit',
        match: /^POST https:\/\/api\.linkedin\.com\/rest\/videos\?action=initializeUpload/,
        reply: {
          json: {
            value: {
              video: 'urn:li:video:1',
              uploadToken: '',
              uploadInstructions: [
                { uploadUrl: 'https://up.example.test/1', firstByte: 0, lastByte: 5 },
                { uploadUrl: 'https://up.example.test/2', firstByte: 6, lastByte: 9 },
              ],
            },
          },
        },
      },
      {
        name: 'part',
        match: /^PUT https:\/\/up\.example\.test\//,
        reply: { headers: { etag: '"e"' } },
      },
      {
        name: 'fin',
        match: /^POST https:\/\/api\.linkedin\.com\/rest\/videos\?action=finalizeUpload/,
        reply: { status: 200 },
      },
    ];
    const net = new FakeNet(routes);
    const out = await new LinkedInAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', video());
    expect(out.status).toBe('published');
    for (const c of net.called('part')) parts.push(String((c.body as Uint8Array).byteLength));
    expect(parts).toEqual(['6', '4']);
  });
});

describe('configurable API versions (I4)', () => {
  it('LinkedIn sends the configured version, with a current default', async () => {
    const s = spec('linkedin');
    const a = new FakeNet(s.routes);
    await new LinkedInAdapter({ ...O, fetchImpl: a.fetch }).publish('AT', s.req);
    expect(a.called('post')[0]!.headers['linkedin-version']).toBe('202601');
    const b = new FakeNet(s.routes);
    await new LinkedInAdapter({
      ...O,
      extra: { apiVersion: '202701' },
      fetchImpl: b.fetch,
    }).publish('AT', s.req);
    expect(b.called('post')[0]!.headers['linkedin-version']).toBe('202701');
  });
  it('Facebook and Instagram use the configured Graph version', () => {
    const u = new FacebookAdapter({ ...O, extra: { apiVersion: 'v99.0' } }).buildAuthorizationUrl({
      redirectUri: 'https://a.test/cb',
      state: 's',
      codeChallenge: 'c',
      scopes: ['x'],
    });
    expect(u).toContain('/v99.0/dialog/oauth');
  });
  it('registry passes apiVersion from env', async () => {
    const s = spec('linkedin');
    const net = new FakeNet(s.routes);
    const m = loadRealAdapters(
      {
        SOCIAL_LINKEDIN_CLIENT_ID: 'a',
        SOCIAL_LINKEDIN_CLIENT_SECRET: 'b',
        SOCIAL_LINKEDIN_API_VERSION: '202702',
      },
      { fetchImpl: net.fetch },
    );
    await m.get('linkedin')!.publish('AT', s.req);
    expect(net.called('post')[0]!.headers['linkedin-version']).toBe('202702');
  });
});

describe('target selection (I5)', () => {
  const code = { code: 'c', codeVerifier: 'v', redirectUri: 'https://a.test/cb' };
  it('Facebook refuses a grant with several Pages', async () => {
    const s = spec('facebook');
    const net = new FakeNet(s.routes).override('accounts', {
      json: {
        data: [
          { id: '1', access_token: 'a' },
          { id: '2', access_token: 'b' },
        ],
      },
    });
    await expect(
      new FacebookAdapter({ ...O, fetchImpl: net.fetch }).exchangeCode(code),
    ).rejects.toThrow(/target_selection_required/);
  });
  it('Google Business refuses several locations or accounts, at connect and publish', async () => {
    const s = spec('google_business');
    const two = new FakeNet(s.routes).override('locations', {
      json: { locations: [{ name: 'locations/1' }, { name: 'locations/2' }] },
    });
    const a = new GoogleBusinessAdapter({ ...O, fetchImpl: two.fetch });
    await expect(a.exchangeCode(code)).rejects.toThrow(/target_selection_required/);
    expect(await a.publish('AT', s.req)).toMatchObject({
      status: 'invalid_content',
      code: 'target_selection_required',
    });
    const accounts = new FakeNet(s.routes).override('accounts', {
      json: { accounts: [{ name: 'accounts/1' }, { name: 'accounts/2' }] },
    });
    await expect(
      new GoogleBusinessAdapter({ ...O, fetchImpl: accounts.fetch }).exchangeCode(code),
    ).rejects.toThrow(/target_selection_required/);
  });
  it('Pinterest refuses several boards unless one is configured', async () => {
    const s = spec('pinterest');
    const many = new FakeNet(s.routes).override('boards', {
      json: { items: [{ id: 'a' }, { id: 'b' }] },
    });
    await expect(
      new PinterestAdapter({ ...O, fetchImpl: many.fetch }).exchangeCode(code),
    ).rejects.toThrow(/target_selection_required/);
    expect(
      await new PinterestAdapter({ ...O, fetchImpl: many.fetch }).publish('AT', s.req),
    ).toMatchObject({
      code: 'target_selection_required',
    });
    const fixed = new PinterestAdapter({ ...O, extra: { boardId: 'b' }, fetchImpl: many.fetch });
    expect((await fixed.publish('AT', s.req)).status).toBe('published');
    expect(JSON.parse(many.called('pin')[0]!.body as string).board_id).toBe('b');
  });
  it('Pinterest refuses an account with no board at connect', async () => {
    const s = spec('pinterest');
    const none = new FakeNet(s.routes).override('boards', { json: { items: [] } });
    await expect(
      new PinterestAdapter({ ...O, fetchImpl: none.fetch }).exchangeCode(code),
    ).rejects.toMatchObject({
      kind: 'invalid',
    });
  });
});

describe('TikTok upload source (I6)', () => {
  it('uploads the file in chunks by default', async () => {
    const s = spec('tiktok');
    const size = 25 * 1024 * 1024;
    const routes = s.routes.filter((r) => r.name !== 'download');
    const net = new FakeNet([big(size), ...routes]);
    const out = await new TikTokAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', video());
    expect(out).toEqual({ status: 'pending', providerJobId: 'v_pub_1' });
    const info = JSON.parse(net.called('init')[0]!.body as string).source_info;
    expect(info).toMatchObject({
      source: 'FILE_UPLOAD',
      video_size: size,
      chunk_size: 10485760,
      total_chunk_count: 2,
    });
    const ups = net.called('upload');
    expect(ups).toHaveLength(2);
    expect(ups[1]!.headers['content-range']).toBe(`bytes 10485760-${size - 1}/${size}`);
  });
  it('pulls from the URL only under the verified prefix', async () => {
    const s = spec('tiktok');
    const net = new FakeNet(s.routes);
    await new TikTokAdapter({
      ...O,
      extra: { verifiedUrlPrefix: 'https://media.example.test/' },
      fetchImpl: net.fetch,
    }).publish('AT', s.req);
    expect(JSON.parse(net.called('init')[0]!.body as string).source_info).toMatchObject({
      source: 'PULL_FROM_URL',
    });
    expect(net.called('download')).toHaveLength(0);
    const other = new FakeNet(s.routes);
    await new TikTokAdapter({
      ...O,
      extra: { verifiedUrlPrefix: 'https://other.test/' },
      fetchImpl: other.fetch,
    }).publish('AT', s.req);
    expect(JSON.parse(other.called('init')[0]!.body as string).source_info.source).toBe(
      'FILE_UPLOAD',
    );
  });
  it('keeps the job pending when a chunk fails, so reconcile decides', async () => {
    const s = spec('tiktok');
    const net = new FakeNet(s.routes).override('upload', { status: 500 });
    expect(await new TikTokAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', s.req)).toEqual({
      status: 'pending',
      providerJobId: 'v_pub_1',
    });
  });
  it('treats a banned user as permanent', async () => {
    const s = spec('tiktok');
    const net = new FakeNet(s.routes).override('init', {
      status: 403,
      json: { error: { code: 'spam_risk_user_banned_from_posting', message: 'x' } },
    });
    expect(
      (await new TikTokAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', s.req)).status,
    ).toBe('invalid_content');
  });
});
