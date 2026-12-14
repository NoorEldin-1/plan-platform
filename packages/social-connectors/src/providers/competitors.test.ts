import { describe, expect, it } from 'vitest';
import {
  COMPETITOR_SUPPORT,
  competitorSupport,
  competitorUnsupportedReason,
  normalizeCompetitorHandle,
  providerSupportsCompetitors,
} from '../capabilities.js';
import { CAPABILITY_MATRIX } from '../capabilities.js';
import { PROVIDER_IDS, ProviderError } from '../types.js';
import { FakeNet, type Route } from './fake-net.js';
import { InstagramAdapter } from './instagram.js';
import { XAdapter } from './x.js';
import { YouTubeAdapter } from './youtube.js';

const O = { clientId: 'id', clientSecret: 'secret', sleep: async () => {} };
const json = (j: unknown, extra: object = {}): Route['reply'] => ({ json: j, ...extra });

describe('competitor support matrix', () => {
  it('covers every account type of every provider exactly once', () => {
    for (const p of CAPABILITY_MATRIX)
      for (const a of p.accountTypes)
        expect(
          COMPETITOR_SUPPORT.filter(
            (c) => c.provider === p.provider && c.accountType === a.accountType,
          ),
          `${p.provider}/${a.accountType}`,
        ).toHaveLength(1);
    expect(COMPETITOR_SUPPORT.length).toBe(
      CAPABILITY_MATRIX.reduce((n, p) => n + p.accountTypes.length, 0),
    );
  });
  it('never marks a real provider verified and explains every unsupported one', () => {
    for (const c of COMPETITOR_SUPPORT) {
      if (c.provider !== 'mock') expect(c.state).not.toBe('verified');
      if (c.state === 'unsupported')
        expect(c.reason, `${c.provider}/${c.accountType}`).toBeTruthy();
    }
    expect(competitorSupport('mock', 'test')?.state).toBe('verified');
  });
  it('tells which providers can track competitors at all', () => {
    const can = PROVIDER_IDS.filter(providerSupportsCompetitors);
    expect(can.sort()).toEqual(['instagram', 'mock', 'x', 'youtube']);
    expect(competitorUnsupportedReason('tiktok')).toBe('no_public_api');
    expect(competitorUnsupportedReason('instagram')).toBeUndefined();
  });
  it('normalizes handles and rejects things that are not handles', () => {
    expect(normalizeCompetitorHandle('  @Some.Brand ')).toBe('some.brand');
    expect(normalizeCompetitorHandle('a')).toBe('a');
    for (const bad of ['', '@', 'has space', '../x', 'a'.repeat(65), '-lead'])
      expect(normalizeCompetitorHandle(bad), bad).toBeUndefined();
  });
});

describe('Instagram Business Discovery', () => {
  const routes: Route[] = [
    { name: 'me', match: /\/me\?fields=user_id$/, reply: json({ user_id: '17' }) },
    {
      name: 'discovery',
      match: /^GET https:\/\/graph\.instagram\.com\/v24\.0\/17\?/,
      reply: json({
        business_discovery: {
          id: '99',
          username: 'rival',
          name: 'Rival Co',
          followers_count: 5200,
          media_count: 310,
          media: {
            data: [
              { like_count: 10, comments_count: 2 },
              { like_count: 30, comments_count: 4 },
            ],
          },
        },
      }),
    },
  ];
  it('reads followers, media count and average engagement of the sampled posts', async () => {
    const net = new FakeNet(routes);
    const snap = await new InstagramAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!(
      'AT',
      'rival',
    );
    expect(snap).toEqual({
      providerProfileId: '99',
      displayName: 'Rival Co',
      followers: 5200,
      mediaCount: 310,
      avgLikes: 20,
      avgComments: 3,
      sampledPosts: 2,
    });
    const fields = new URL(net.called('discovery')[0]!.url).searchParams.get('fields');
    expect(fields).toContain('business_discovery.username(rival)');
  });
  it('strips characters that could break out of the fields expression', async () => {
    const net = new FakeNet(routes);
    await new InstagramAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'a){(b');
    const fields = new URL(net.called('discovery')[0]!.url).searchParams.get('fields');
    expect(fields).toContain('business_discovery.username(ab){');
  });
  it('an account the provider will not discover is invalid, not an empty success', async () => {
    const net = new FakeNet(routes).override('discovery', json({ business_discovery: null }));
    await expect(
      new InstagramAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'x'),
    ).rejects.toMatchObject({ kind: 'invalid' });
    net.override('discovery', { status: 400, json: { error: { code: 110, message: 'no' } } });
    await expect(
      new InstagramAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'x'),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('X user lookup', () => {
  it('reads public metrics by username', async () => {
    const net = new FakeNet([
      {
        name: 'user',
        match: /\/2\/users\/by\/username\/rival\?/,
        reply: json({
          data: {
            id: '5',
            name: 'Rival',
            public_metrics: { followers_count: 900, tweet_count: 77 },
          },
        }),
      },
    ]);
    expect(
      await new XAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'rival'),
    ).toEqual({
      providerProfileId: '5',
      displayName: 'Rival',
      followers: 900,
      mediaCount: 77,
      avgLikes: null,
      avgComments: null,
      sampledPosts: 0,
    });
  });
  it('maps a missing user and exhausted credits', async () => {
    const net = new FakeNet([
      { name: 'user', match: /by\/username/, reply: json({ errors: [{ title: 'Not Found' }] }) },
    ]);
    await expect(
      new XAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'ghost'),
    ).rejects.toMatchObject({ kind: 'invalid' });
    net.override('user', { status: 402 });
    await expect(
      new XAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'ghost'),
    ).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});

describe('YouTube channel by handle', () => {
  const channel = (stats: object) =>
    new FakeNet([
      {
        name: 'ch',
        match: /\/channels\?.*forHandle=%40rival/,
        reply: json({ items: [{ id: 'UC9', snippet: { title: 'Rival TV' }, statistics: stats }] }),
      },
    ]);
  it('reads subscribers and video count', async () => {
    const net = channel({ subscriberCount: '12000', videoCount: '88' });
    expect(
      await new YouTubeAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'rival'),
    ).toMatchObject({
      providerProfileId: 'UC9',
      displayName: 'Rival TV',
      followers: 12000,
      mediaCount: 88,
    });
  });
  it('a hidden subscriber count reports no followers instead of zero', async () => {
    const net = channel({ hiddenSubscriberCount: true, subscriberCount: '0', videoCount: '3' });
    expect(
      (await new YouTubeAdapter({ ...O, fetchImpl: net.fetch }).fetchCompetitor!('AT', 'rival'))
        .followers,
    ).toBeNull();
  });
});
