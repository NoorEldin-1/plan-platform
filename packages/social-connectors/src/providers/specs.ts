import type { ProviderAdapter, ProviderId, PublishRequest } from '../types.js';
import type { Route } from './fake-net.js';
import type { RealProviderOptions } from './common.js';
import { FacebookAdapter } from './facebook.js';
import { GoogleBusinessAdapter } from './google-business.js';
import { InstagramAdapter } from './instagram.js';
import { LinkedInAdapter } from './linkedin.js';
import { PinterestAdapter } from './pinterest.js';
import { ThreadsAdapter } from './threads.js';
import { TikTokAdapter } from './tiktok.js';
import { XAdapter } from './x.js';
import { YouTubeAdapter } from './youtube.js';

export interface Spec {
  id: Exclude<ProviderId, 'mock'>;
  make: (o: RealProviderOptions) => ProviderAdapter;
  accountType: string;
  routes: Route[];
  /** Name of the call that creates the post (or job). */
  finalRoute: string;
  /** Name of a repeatable call made before the final one. */
  earlyRoute: string;
  req: PublishRequest;
  expectPublish: 'published' | 'pending';
  expectIdentityId: string;
  /** Route used by refresh(), when it differs from `token`. */
  refreshRoute?: string;
  authorizeHost: string;
  clientIdParam: string;
  /** Whether the provider keeps a refresh token that survives refresh (Google). */
  hasRefreshToken: boolean;
}

const MEDIA = 'https://media.example.test';
const bytes = new Uint8Array([1, 2, 3, 4]);
const token = { access_token: 'AT-new', refresh_token: 'RT-new', expires_in: 3600 };
const text = (t: string): PublishRequest => ({ idempotencyKey: 'key-1', text: t, media: [] });
const image: PublishRequest = {
  idempotencyKey: 'key-1',
  text: 'Caption',
  media: [{ kind: 'image', url: `${MEDIA}/a.jpg`, mimeType: 'image/jpeg' }],
};
const video: PublishRequest = {
  idempotencyKey: 'key-1',
  text: 'Title line\nBody',
  media: [{ kind: 'video', url: `${MEDIA}/v.mp4`, mimeType: 'video/mp4' }],
};
const dl = (path: string): Route => ({
  name: 'download',
  match: new RegExp(`^GET ${MEDIA.replace(/\./g, '\\.')}${path}`),
  reply: { bytes },
});

const googleToken = { ...token, scope: 'a b' };

export const SPECS: Spec[] = [
  {
    id: 'facebook',
    make: (o) => new FacebookAdapter(o),
    accountType: 'page',
    req: text('Hello page'),
    expectPublish: 'published',
    expectIdentityId: 'p1',
    authorizeHost: 'www.facebook.com',
    clientIdParam: 'client_id',
    hasRefreshToken: false,
    earlyRoute: 'me',
    finalRoute: 'feed',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/graph\.facebook\.com\/v24\.0\/oauth\/access_token/,
        reply: { json: { access_token: 'UT', expires_in: 5000 } },
      },
      {
        name: 'accounts',
        match: /^GET .*\/me\/accounts/,
        reply: {
          json: { data: [{ id: 'p1', name: 'Page', username: 'page', access_token: 'PT' }] },
        },
      },
      {
        name: 'perms',
        match: /^GET .*\/me\/permissions/,
        reply: {
          json: {
            data: [
              { permission: 'pages_manage_posts', status: 'granted' },
              { permission: 'x', status: 'declined' },
            ],
          },
        },
      },
      { name: 'me', match: /^GET .*\/me\?fields=id$/, reply: { json: { id: 'p1' } } },
      { name: 'feed', match: /^POST .*\/p1\/feed/, reply: { json: { id: 'p1_9' } } },
      { name: 'revoke', match: /^DELETE .*\/me\/permissions/, reply: { json: { success: true } } },
    ],
  },
  {
    id: 'instagram',
    make: (o) => new InstagramAdapter(o),
    accountType: 'business',
    req: image,
    expectPublish: 'published',
    expectIdentityId: '17',
    authorizeHost: 'www.instagram.com',
    clientIdParam: 'client_id',
    hasRefreshToken: false,
    refreshRoute: 'refresh',
    earlyRoute: 'me',
    finalRoute: 'publish',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/api\.instagram\.com\/oauth\/access_token/,
        reply: {
          json: { access_token: 'ST', user_id: 17, permissions: 'instagram_business_basic' },
        },
      },
      {
        name: 'longlived',
        match: /^GET https:\/\/graph\.instagram\.com\/access_token\?/,
        reply: { json: { access_token: 'LT', expires_in: 5000000 } },
      },
      {
        name: 'refresh',
        match: /^GET https:\/\/graph\.instagram\.com\/refresh_access_token\?/,
        reply: { json: { access_token: 'LT2', expires_in: 5000000 } },
      },
      {
        name: 'identity',
        match: /^GET .*\/me\?fields=user_id,username/,
        reply: { json: { user_id: '17', username: 'ig', name: 'IG', account_type: 'BUSINESS' } },
      },
      { name: 'me', match: /^GET .*\/me\?fields=user_id$/, reply: { json: { user_id: '17' } } },
      { name: 'container', match: /^POST .*\/17\/media$/, reply: { json: { id: 'c1' } } },
      { name: 'publish', match: /^POST .*\/17\/media_publish/, reply: { json: { id: 'm1' } } },
    ],
  },
  {
    id: 'linkedin',
    make: (o) => new LinkedInAdapter(o),
    accountType: 'member',
    req: text('Hello (world)'),
    expectPublish: 'published',
    expectIdentityId: 'abc',
    authorizeHost: 'www.linkedin.com',
    clientIdParam: 'client_id',
    hasRefreshToken: true,
    earlyRoute: 'me',
    finalRoute: 'post',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/www\.linkedin\.com\/oauth\/v2\/accessToken/,
        reply: { json: token },
      },
      {
        name: 'me',
        match: /^GET https:\/\/api\.linkedin\.com\/v2\/userinfo/,
        reply: { json: { sub: 'abc', name: 'Member' } },
      },
      {
        name: 'post',
        match: /^POST https:\/\/api\.linkedin\.com\/rest\/posts/,
        reply: { status: 201, headers: { 'x-restli-id': 'urn:li:share:1' } },
      },
    ],
  },
  {
    id: 'tiktok',
    make: (o) => new TikTokAdapter(o),
    accountType: 'creator',
    req: video,
    expectPublish: 'pending',
    expectIdentityId: 'open1',
    authorizeHost: 'www.tiktok.com',
    clientIdParam: 'client_key',
    hasRefreshToken: true,
    earlyRoute: 'creator',
    finalRoute: 'init',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/open\.tiktokapis\.com\/v2\/oauth\/token\//,
        reply: { json: { ...token, open_id: 'open1', scope: 'user.info.basic,video.publish' } },
      },
      {
        name: 'user',
        match: /^GET .*\/v2\/user\/info\//,
        reply: {
          json: {
            data: { user: { open_id: 'open1', display_name: 'T', username: 'tt' } },
            error: { code: 'ok' },
          },
        },
      },
      {
        name: 'creator',
        match: /^POST .*creator_info\/query/,
        reply: {
          json: {
            data: { privacy_level_options: ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'] },
            error: { code: 'ok' },
          },
        },
      },
      {
        name: 'init',
        match: /^POST .*video\/init/,
        reply: {
          json: {
            data: { publish_id: 'v_pub_1', upload_url: 'https://upload.example.test/tt' },
            error: { code: 'ok' },
          },
        },
      },
      dl('/v.mp4'),
      { name: 'upload', match: /^PUT https:\/\/upload\.example\.test\/tt/, reply: { status: 201 } },
      {
        name: 'status',
        match: /^POST .*status\/fetch/,
        reply: {
          json: {
            data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['777'] },
            error: { code: 'ok' },
          },
        },
      },
    ],
  },
  {
    id: 'x',
    make: (o) => new XAdapter(o),
    accountType: 'profile',
    req: text('Hello X'),
    expectPublish: 'published',
    expectIdentityId: 'u1',
    authorizeHost: 'x.com',
    clientIdParam: 'client_id',
    hasRefreshToken: true,
    earlyRoute: '',
    finalRoute: 'tweet',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/api\.x\.com\/2\/oauth2\/token/,
        reply: { json: token },
      },
      {
        name: 'me',
        match: /^GET https:\/\/api\.x\.com\/2\/users\/me/,
        reply: { json: { data: { id: 'u1', name: 'X User', username: 'xu' } } },
      },
      {
        name: 'tweet',
        match: /^POST https:\/\/api\.x\.com\/2\/tweets/,
        reply: { status: 201, json: { data: { id: '123', text: 'Hello X' } } },
      },
    ],
  },
  {
    id: 'youtube',
    make: (o) => new YouTubeAdapter(o),
    accountType: 'channel',
    req: video,
    expectPublish: 'published',
    expectIdentityId: 'UC1',
    authorizeHost: 'accounts.google.com',
    clientIdParam: 'client_id',
    hasRefreshToken: true,
    earlyRoute: 'session',
    finalRoute: 'upload',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/oauth2\.googleapis\.com\/token/,
        reply: { json: googleToken },
      },
      {
        name: 'channel',
        match: /^GET .*\/youtube\/v3\/channels\?part=snippet/,
        reply: { json: { items: [{ id: 'UC1', snippet: { title: 'Chan', customUrl: '@chan' } }] } },
      },
      dl('/v.mp4'),
      {
        name: 'session',
        match: /^POST https:\/\/www\.googleapis\.com\/upload\/youtube\/v3\/videos/,
        reply: { headers: { location: 'https://upload.example.test/session1' } },
      },
      {
        name: 'upload',
        match: /^PUT https:\/\/upload\.example\.test\/session1/,
        reply: { json: { id: 'vid1' } },
      },
    ],
  },
  {
    id: 'threads',
    make: (o) => new ThreadsAdapter(o),
    accountType: 'profile',
    req: text('Hello threads'),
    expectPublish: 'published',
    expectIdentityId: 't1',
    authorizeHost: 'threads.net',
    clientIdParam: 'client_id',
    hasRefreshToken: false,
    refreshRoute: 'refresh',
    earlyRoute: 'me',
    finalRoute: 'publish',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/graph\.threads\.net\/oauth\/access_token/,
        reply: { json: { access_token: 'ST', user_id: 't1' } },
      },
      {
        name: 'longlived',
        match: /^GET https:\/\/graph\.threads\.net\/access_token\?/,
        reply: { json: { access_token: 'LT', expires_in: 5000000 } },
      },
      {
        name: 'refresh',
        match: /^GET https:\/\/graph\.threads\.net\/refresh_access_token\?/,
        reply: { json: { access_token: 'LT2', expires_in: 5000000 } },
      },
      {
        name: 'identity',
        match: /^GET .*\/me\?fields=id,username/,
        reply: { json: { id: 't1', username: 'th', name: 'Th' } },
      },
      { name: 'me', match: /^GET .*\/me\?fields=id$/, reply: { json: { id: 't1' } } },
      { name: 'container', match: /^POST .*\/t1\/threads$/, reply: { json: { id: 'c1' } } },
      { name: 'publish', match: /^POST .*\/t1\/threads_publish/, reply: { json: { id: 'p1' } } },
    ],
  },
  {
    id: 'pinterest',
    make: (o) => new PinterestAdapter(o),
    accountType: 'business',
    req: image,
    expectPublish: 'published',
    expectIdentityId: 'pin-user-1',
    authorizeHost: 'www.pinterest.com',
    clientIdParam: 'client_id',
    hasRefreshToken: true,
    earlyRoute: 'boards',
    finalRoute: 'pin',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/api\.pinterest\.com\/v5\/oauth\/token/,
        reply: { json: { ...token, scope: 'boards:read,pins:write' } },
      },
      {
        name: 'account',
        match: /^GET .*\/v5\/user_account/,
        reply: { json: { id: 'pin-user-1', username: 'pinner', account_type: 'BUSINESS' } },
      },
      { name: 'boards', match: /^GET .*\/v5\/boards/, reply: { json: { items: [{ id: 'b1' }] } } },
      { name: 'pin', match: /^POST .*\/v5\/pins/, reply: { status: 201, json: { id: 'pin9' } } },
    ],
  },
  {
    id: 'google_business',
    make: (o) => new GoogleBusinessAdapter(o),
    accountType: 'location',
    req: text('Offer this week'),
    expectPublish: 'published',
    expectIdentityId: 'accounts/1/locations/2',
    authorizeHost: 'accounts.google.com',
    clientIdParam: 'client_id',
    hasRefreshToken: true,
    earlyRoute: 'accounts',
    finalRoute: 'post',
    routes: [
      {
        name: 'token',
        match: /^POST https:\/\/oauth2\.googleapis\.com\/token/,
        reply: { json: { ...token, scope: 'https://www.googleapis.com/auth/business.manage' } },
      },
      {
        name: 'accounts',
        match: /^GET https:\/\/mybusinessaccountmanagement\.googleapis\.com\/v1\/accounts$/,
        reply: { json: { accounts: [{ name: 'accounts/1' }] } },
      },
      {
        name: 'locations',
        match:
          /^GET https:\/\/mybusinessbusinessinformation\.googleapis\.com\/v1\/accounts\/1\/locations/,
        reply: { json: { locations: [{ name: 'locations/2', title: 'Shop' }] } },
      },
      {
        name: 'post',
        match:
          /^POST https:\/\/mybusiness\.googleapis\.com\/v4\/accounts\/1\/locations\/2\/localPosts/,
        reply: {
          json: {
            name: 'accounts/1/locations/2/localPosts/9',
            searchUrl: 'https://g.example.test/p',
          },
        },
      },
    ],
  },
];
