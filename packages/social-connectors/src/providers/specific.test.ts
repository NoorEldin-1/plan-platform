import { describe, expect, it } from 'vitest';
import { FakeNet, type Route } from './fake-net.js';
import { InstagramAdapter } from './instagram.js';
import { escapeLinkedInText } from './linkedin.js';
import { TikTokAdapter } from './tiktok.js';
import { ThreadsAdapter } from './threads.js';
import { XAdapter, xWeightedLength } from './x.js';
import { YouTubeAdapter, youtubeTitle } from './youtube.js';
import { PinterestAdapter } from './pinterest.js';
import { RealAdapter } from './common.js';
import { SPECS } from './specs.js';
import { loadRealAdapters, requireAdapter, ProviderNotConfiguredError } from './registry.js';

const O = { clientId: 'id', clientSecret: 'secret', sleep: async () => {} };
const spec = (id: string) => SPECS.find((s) => s.id === id)!;

describe('text helpers', () => {
  it('escapes LinkedIn reserved characters', () => {
    expect(escapeLinkedInText('a (b) #c @d *e* _f_ ~g | {h} [i] <j> \\')).toBe(
      'a \\(b\\) \\#c \\@d \\*e\\* \\_f\\_ \\~g \\| \\{h\\} \\[i\\] \\<j\\> \\\\',
    );
  });
  it('counts X URLs as 23 characters', () => {
    expect(xWeightedLength(`hi https://example.com/${'a'.repeat(100)}`)).toBe(3 + 23);
  });
  it('derives a YouTube title from the first line', () => {
    expect(youtubeTitle('<Big> news\nmore')).toBe('Big news');
    expect(youtubeTitle('x'.repeat(200))).toHaveLength(100);
  });
});

describe('X', () => {
  it('uses the reset header for rate limits', async () => {
    const net = new FakeNet(spec('x').routes).override('tweet', {
      status: 429,
      headers: { 'x-rate-limit-reset': String(Math.floor(Date.now() / 1000) + 120) },
    });
    const out = await new XAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', spec('x').req);
    expect(out.status).toBe('rate_limited');
    if (out.status === 'rate_limited') expect(out.retryAfterMs).toBeGreaterThan(100_000);
  });
  it('treats exhausted credits (402) as retry-later, not a content error', async () => {
    const net = new FakeNet(spec('x').routes).override('tweet', { status: 402 });
    const out = await new XAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', spec('x').req);
    expect(out.status).toBe('rate_limited');
  });
  it('uploads an image then attaches it to the tweet', async () => {
    const routes: Route[] = [
      { name: 'dl', match: /^GET https:\/\/m\.test\//, reply: { bytes: new Uint8Array([1]) } },
      {
        name: 'upload',
        match: /^POST https:\/\/api\.x\.com\/2\/media\/upload$/,
        reply: { json: { data: { id: 'm1' } } },
      },
      ...spec('x').routes,
    ];
    const net = new FakeNet(routes);
    const out = await new XAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', {
      idempotencyKey: 'k',
      text: 'pic',
      media: [{ kind: 'image', url: 'https://m.test/a.png', mimeType: 'image/png' }],
    });
    expect(out.status).toBe('published');
    expect(JSON.parse(net.called('tweet')[0]!.body as string).media.media_ids).toEqual(['m1']);
  });
  it('sends client credentials with Basic auth and PKCE verifier', async () => {
    const net = new FakeNet(spec('x').routes);
    await new XAdapter({ ...O, fetchImpl: net.fetch }).exchangeCode({
      code: 'c',
      codeVerifier: 'ver',
      redirectUri: 'https://a.test/cb',
    });
    const call = net.called('token')[0]!;
    expect(call.headers.authorization).toBe(`Basic ${Buffer.from('id:secret').toString('base64')}`);
    expect(String(call.body)).toContain('code_verifier=ver');
  });
});

describe('Instagram and Threads video flow', () => {
  const finished = (
    host: string,
    ver: string,
    key: 'status_code' | 'status',
    userKey: string,
  ): Route[] => [
    {
      name: 'st',
      match: new RegExp(`^GET https://${host}/${ver}/c1\\?`),
      reply: { json: { [key]: 'FINISHED' } },
    },
    {
      name: 'me',
      match: new RegExp(`^GET https://${host}/${ver}/me\\?`),
      reply: { json: { [userKey]: 'u1' } },
    },
    {
      name: 'pub',
      match: /^POST .*\/u1\/(media_publish|threads_publish)/,
      reply: { json: { id: 'post1' } },
    },
  ];
  it('Instagram: video publish is pending, reconcile publishes once FINISHED', async () => {
    const net = new FakeNet([
      { name: 'me', match: /^GET .*\/me\?fields=user_id$/, reply: { json: { user_id: 'u1' } } },
      { name: 'container', match: /^POST .*\/u1\/media$/, reply: { json: { id: 'c1' } } },
      ...finished('graph.instagram.com', 'v24.0', 'status_code', 'user_id'),
    ]);
    const a = new InstagramAdapter({ ...O, fetchImpl: net.fetch });
    const req = {
      idempotencyKey: 'k',
      text: 't',
      media: [{ kind: 'video' as const, url: 'https://m.test/v.mp4', mimeType: 'video/mp4' }],
    };
    expect(await a.publish('AT', req)).toEqual({ status: 'pending', providerJobId: 'c1' });
    expect(net.called('pub')).toHaveLength(0);
    expect(await a.reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' })).toEqual({
      status: 'published',
      providerPostId: 'post1',
    });
  });
  it('Instagram: processing stays pending, ERROR is provably not created', async () => {
    const mk = (code: string) =>
      new InstagramAdapter({
        ...O,
        fetchImpl: new FakeNet([{ name: 's', match: /./, reply: { json: { status_code: code } } }])
          .fetch,
      });
    expect(
      await mk('IN_PROGRESS').reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' }),
    ).toEqual({ status: 'pending', providerJobId: 'c1' });
    expect(await mk('ERROR').reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' })).toEqual(
      { status: 'not_found' },
    );
  });
  it('Instagram: a failing reconcile lookup stays unknown', async () => {
    const a = new InstagramAdapter({
      ...O,
      fetchImpl: new FakeNet([{ name: 's', match: /./, reply: { network: true } }]).fetch,
    });
    expect(await a.reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' })).toEqual({
      status: 'unknown',
    });
  });
  it('Threads: media post is pending then published by reconcile', async () => {
    const net = new FakeNet([
      { name: 'me', match: /^GET .*\/me\?fields=id$/, reply: { json: { id: 'u1' } } },
      { name: 'container', match: /^POST .*\/u1\/threads$/, reply: { json: { id: 'c1' } } },
      ...finished('graph.threads.net', 'v1.0', 'status', 'id'),
    ]);
    const a = new ThreadsAdapter({ ...O, fetchImpl: net.fetch });
    const req = {
      idempotencyKey: 'k',
      text: 't',
      media: [{ kind: 'image' as const, url: 'https://m.test/a.png', mimeType: 'image/png' }],
    };
    expect(await a.publish('AT', req)).toEqual({ status: 'pending', providerJobId: 'c1' });
    expect(await a.reconcile('AT', { idempotencyKey: 'k', providerJobId: 'c1' })).toEqual({
      status: 'published',
      providerPostId: 'post1',
    });
  });
  it('stores the access token as the refresh token so the manager can refresh it', async () => {
    const s = spec('instagram');
    const net = new FakeNet(s.routes);
    const r = await new InstagramAdapter({ ...O, fetchImpl: net.fetch }).exchangeCode({
      code: 'c',
      codeVerifier: 'v',
      redirectUri: 'https://a.test/cb',
    });
    expect(r.tokens.refreshToken).toBe(r.tokens.accessToken);
    expect(r.tokens.expiresAt).toBeInstanceOf(Date);
  });
});

describe('TikTok', () => {
  const rec = (status: object) =>
    new TikTokAdapter({
      ...O,
      fetchImpl: new FakeNet([
        { name: 's', match: /./, reply: { json: { data: status, error: { code: 'ok' } } } },
      ]).fetch,
    });
  it('defaults to private posts', async () => {
    const net = new FakeNet(spec('tiktok').routes);
    await new TikTokAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', spec('tiktok').req);
    expect(JSON.parse(net.called('init')[0]!.body as string).post_info.privacy_level).toBe(
      'SELF_ONLY',
    );
  });
  it('refuses a privacy level the creator cannot use', async () => {
    const net = new FakeNet(spec('tiktok').routes);
    const out = await new TikTokAdapter({
      ...O,
      extra: { privacyLevel: 'FOLLOWER_OF_CREATOR' },
      fetchImpl: net.fetch,
    }).publish('AT', spec('tiktok').req);
    expect(out).toMatchObject({ status: 'invalid_content', code: 'privacy_level_unavailable' });
    expect(net.called('init')).toHaveLength(0);
  });
  it('maps body-level spam limit to rate_limited', async () => {
    const net = new FakeNet(spec('tiktok').routes).override('init', {
      status: 400,
      json: { error: { code: 'spam_risk_too_many_posts', message: 'x' } },
    });
    const out = await new TikTokAdapter({ ...O, fetchImpl: net.fetch }).publish(
      'AT',
      spec('tiktok').req,
    );
    expect(out.status).toBe('rate_limited');
  });
  it('reconciles publish status', async () => {
    const q = { idempotencyKey: 'k', providerJobId: 'p' };
    expect(
      await rec({ status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['9'] }).reconcile(
        'AT',
        q,
      ),
    ).toEqual({ status: 'published', providerPostId: '9' });
    expect(await rec({ status: 'PROCESSING_DOWNLOAD' }).reconcile('AT', q)).toEqual({
      status: 'pending',
      providerJobId: 'p',
    });
    expect(await rec({ status: 'FAILED' }).reconcile('AT', q)).toEqual({ status: 'not_found' });
  });
});

describe('YouTube', () => {
  it('defaults to private and streams to the session URL', async () => {
    const net = new FakeNet(spec('youtube').routes);
    await new YouTubeAdapter({ ...O, fetchImpl: net.fetch }).publish('AT', spec('youtube').req);
    expect(JSON.parse(net.called('session')[0]!.body as string).status.privacyStatus).toBe(
      'private',
    );
    expect(net.called('upload')).toHaveLength(1);
  });
  it('maps quotaExceeded to rate_limited', async () => {
    const net = new FakeNet(spec('youtube').routes).override('upload', {
      status: 403,
      json: { error: { errors: [{ reason: 'quotaExceeded' }] } },
    });
    const out = await new YouTubeAdapter({ ...O, fetchImpl: net.fetch }).publish(
      'AT',
      spec('youtube').req,
    );
    expect(out.status).toBe('rate_limited');
  });
  it('requires a refresh token on connect', async () => {
    const net = new FakeNet(spec('youtube').routes).override('token', {
      json: { access_token: 'a', expires_in: 10 },
    });
    await expect(
      new YouTubeAdapter({ ...O, fetchImpl: net.fetch }).exchangeCode({
        code: 'c',
        codeVerifier: 'v',
        redirectUri: 'x',
      }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});

describe('Pinterest', () => {
  it('refuses a post when the account has no board', async () => {
    const net = new FakeNet(spec('pinterest').routes).override('boards', { json: { items: [] } });
    const out = await new PinterestAdapter({ ...O, fetchImpl: net.fetch }).publish(
      'AT',
      spec('pinterest').req,
    );
    expect(out).toMatchObject({ status: 'invalid_content', code: 'no_board' });
  });
  it('can target the sandbox host', async () => {
    const routes = spec('pinterest').routes.map((r) => ({
      ...r,
      match: new RegExp(r.match.source.replace('api\\.pinterest', '.*')),
    }));
    const net = new FakeNet(routes);
    await new PinterestAdapter({
      ...O,
      extra: { baseUrl: 'https://api-sandbox.pinterest.com/v5' },
      fetchImpl: net.fetch,
    }).publish('AT', spec('pinterest').req);
    expect(net.called('pin')[0]!.url).toBe('https://api-sandbox.pinterest.com/v5/pins');
  });
});

describe('metrics and inbox', () => {
  it('maps X public metrics', async () => {
    const net = new FakeNet([
      { name: 'me', match: /users\/me$/, reply: { json: { data: { id: 'u1' } } } },
      {
        name: 't',
        match: /users\/u1\/tweets/,
        reply: {
          json: {
            data: [{ id: '1', public_metrics: { like_count: 3 } }],
            meta: { next_token: 'n' },
          },
        },
      },
    ]);
    const p = await new XAdapter({ ...O, fetchImpl: net.fetch }).fetchMetrics('AT');
    expect(p.items[0]).toMatchObject({ providerPostId: '1', metric: 'like_count', value: 3 });
    expect(p.nextCursor).toBe('n');
  });
  it('maps a revoked read to ProviderError revoked', async () => {
    const net = new FakeNet([{ name: 'x', match: /./, reply: { status: 401 } }]);
    await expect(
      new XAdapter({ ...O, fetchImpl: net.fetch }).fetchMetrics('AT'),
    ).rejects.toMatchObject({ kind: 'revoked' });
  });
  it('every real provider implements metrics and inbox reads (none falls back to the unsupported default)', () => {
    for (const spec of SPECS) {
      const a = spec.make(O);
      expect(a.fetchMetrics, `${spec.id} metrics`).not.toBe(RealAdapter.prototype.fetchMetrics);
      expect(a.fetchInbox, `${spec.id} inbox`).not.toBe(RealAdapter.prototype.fetchInbox);
    }
  });
  it('the unsupported default says so', async () => {
    const a = new XAdapter(O);
    await expect(RealAdapter.prototype.fetchInbox.call(a, 'AT')).rejects.toMatchObject({
      kind: 'unsupported',
    });
    await expect(RealAdapter.prototype.fetchMetrics.call(a, 'AT')).rejects.toMatchObject({
      kind: 'unsupported',
    });
  });
  it('reads YouTube comments', async () => {
    const net = new FakeNet([
      { name: 'ch', match: /channels\?part=id/, reply: { json: { items: [{ id: 'UC1' }] } } },
      {
        name: 'ct',
        match: /commentThreads/,
        reply: {
          json: {
            items: [
              {
                id: 'c1',
                snippet: {
                  topLevelComment: {
                    snippet: {
                      authorDisplayName: 'A',
                      textOriginal: 'hi',
                      publishedAt: '2026-01-01T00:00:00Z',
                    },
                  },
                },
              },
            ],
          },
        },
      },
    ]);
    const p = await new YouTubeAdapter({ ...O, fetchImpl: net.fetch }).fetchInbox('AT');
    expect(p.items[0]).toMatchObject({ id: 'c1', kind: 'comment', from: 'A', text: 'hi' });
  });
});

describe('registry', () => {
  it('registers only configured providers', () => {
    const m = loadRealAdapters({ SOCIAL_X_CLIENT_ID: 'a', SOCIAL_X_CLIENT_SECRET: 'b' });
    expect([...m.keys()]).toEqual(['x']);
  });
  it('refuses unconfigured providers cleanly', () => {
    const m = loadRealAdapters({});
    expect(m.size).toBe(0);
    expect(() => requireAdapter(m, 'facebook')).toThrow(ProviderNotConfiguredError);
  });
  it('fails fast on a half-configured provider', () => {
    expect(() => loadRealAdapters({ SOCIAL_TIKTOK_CLIENT_ID: 'a' })).toThrow(
      /must be set together/,
    );
  });
  it('reads provider specific settings from env', async () => {
    const net = new FakeNet(spec('google_business').routes);
    const m = loadRealAdapters(
      {
        SOCIAL_GOOGLE_BUSINESS_CLIENT_ID: 'a',
        SOCIAL_GOOGLE_BUSINESS_CLIENT_SECRET: 'b',
        SOCIAL_GOOGLE_BUSINESS_LANGUAGE_CODE: 'ar',
      },
      { fetchImpl: net.fetch },
    );
    await m.get('google_business')!.publish('AT', spec('google_business').req);
    expect(JSON.parse(net.called('post')[0]!.body as string).languageCode).toBe('ar');
  });
});
