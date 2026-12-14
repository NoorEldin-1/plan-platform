// Mock social provider (test double). Self-contained, erasable TypeScript only (no enums, no parameter
// properties, no relative imports) so `node --experimental-strip-types` can run it in the compose service.
// It simulates: OAuth with PKCE + state, refresh-token rotation, success, transient failure, rate limit,
// uncertain result (post applied or lost, connection dropped), async publish, revocation, metrics and inbox.
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

export type PublishScenario =
  | 'success'
  | 'transient'
  | 'rate_limit'
  | 'uncertain_applied'
  | 'uncertain_lost'
  | 'invalid'
  | 'target_selection'
  | 'pending';

export interface MockProviderState {
  /** Provider-side post creations per idempotency key (proves nothing was double-posted). */
  creations: Record<string, number>;
  /** Publish requests received per idempotency key. */
  requests: Record<string, number>;
  revokedAccounts: string[];
  refreshGrants: number;
  /** Metrics requests received (test-only visibility). */
  metricsRequests: number;
}

interface Post {
  id: string;
  account: string;
  text: string;
  done: boolean;
}

const rand = (n = 24): string => randomBytes(n).toString('base64url');

export interface MockProvider {
  url: string;
  close(): Promise<void>;
  state(): MockProviderState;
  /** Queues publish outcomes; with `account` only that provider account's publishes consume them. */
  script(outcomes: PublishScenario[], account?: string): void;
  revokeAccount(account: string): void;
  setAccessTokenTtlSeconds(seconds: number): void;
  /** Delays every token endpoint answer (simulates a slow provider). */
  setTokenDelayMs(ms: number): void;
  /**
   * Values the metrics endpoint reports for every completed post (test-only). Defaults: 100 impressions, 10 likes.
   * The endpoint reports the posts the account really created; an account without any keeps the legacy fixed pages.
   */
  setMetricValues(values: { impressions?: number; likes?: number }): void;
  /** The next metrics requests answer with these outcomes (`rate_limit` = 429 + Retry-After, `transient` = 503). */
  scriptMetrics(outcomes: ('rate_limit' | 'transient')[]): void;
  reset(): void;
}

export async function startMockProvider(
  opts: { port?: number; host?: string } = {},
): Promise<MockProvider> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The mock social provider must never run in production');
  }

  const codes = new Map<
    string,
    { challenge: string; redirectUri: string; account: string; scope: string }
  >();
  const access = new Map<string, { account: string; expiresAt: number }>();
  const refresh = new Map<string, { account: string; scope: string }>();
  const usedRefresh = new Set<string>();
  const revoked = new Set<string>();
  const posts = new Map<string, Post>(); // by idempotency key
  const jobs = new Map<string, string>(); // job id -> key
  let queue: PublishScenario[] = [];
  const accountQueues = new Map<string, PublishScenario[]>();
  let metricQueue: ('rate_limit' | 'transient')[] = [];
  let metricValues = { impressions: 100, likes: 10 };
  let ttl = 3600;
  let tokenDelayMs = 0;
  let refreshGrants = 0;
  let metricsRequests = 0;
  const competitorReads: Record<string, number> = {};
  let creations: Record<string, number> = {};
  let requests: Record<string, number> = {};

  const json = (
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): void => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...headers,
    });
    res.end(JSON.stringify(body));
  };

  const readBody = async (req: IncomingMessage): Promise<Record<string, string>> => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return {};
    if ((req.headers['content-type'] ?? '').includes('application/json')) {
      return JSON.parse(raw) as Record<string, string>;
    }
    return Object.fromEntries(new URLSearchParams(raw));
  };

  const issue = (account: string, scope: string): Record<string, unknown> => {
    const at = `at_${rand()}`;
    const rt = `rt_${rand()}`;
    access.set(at, { account, expiresAt: Date.now() + ttl * 1000 });
    refresh.set(rt, { account, scope });
    return { access_token: at, refresh_token: rt, expires_in: ttl, scope, token_type: 'Bearer' };
  };

  const authAccount = (req: IncomingMessage): string | undefined => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const t = m?.[1] ? access.get(m[1]) : undefined;
    if (!t || t.expiresAt <= Date.now() || revoked.has(t.account)) return undefined;
    return t.account;
  };

  const create = (key: string, account: string, text: string, done: boolean): Post => {
    const existing = posts.get(key);
    if (existing) return existing;
    const post: Post = { id: `post_${rand(9)}`, account, text, done };
    posts.set(key, post);
    creations[key] = (creations[key] ?? 0) + 1;
    return post;
  };

  const page = (kind: 'metrics' | 'inbox', cursor: number): Record<string, unknown> => {
    const size = 2;
    const items = [];
    for (let i = cursor * size; i < cursor * size + size; i += 1) {
      // Inbox page 2 repeats the last event of page 1, as providers do across polling and webhooks.
      const n = kind === 'inbox' && cursor === 1 && i === 2 ? 1 : i;
      items.push(
        kind === 'metrics'
          ? {
              providerPostId: `post_${n}`,
              metric: 'impressions',
              value: 100 + n,
              collectedAt: '2026-01-01T00:00:00.000Z',
            }
          : {
              id: `evt_${n}`,
              kind: 'comment',
              from: `user_${n}`,
              text: `hello ${n}`,
              at: '2026-01-01T00:00:00.000Z',
            },
      );
    }
    return { items, next_cursor: cursor < 2 ? String(cursor + 1) : null };
  };

  /** Metrics of the posts this account really created (completed ones), one page. */
  const postMetrics = (account: string): Record<string, unknown> | undefined => {
    const mine = [...posts.values()].filter((p) => p.account === account && p.done);
    if (mine.length === 0) return undefined;
    const collectedAt = new Date().toISOString();
    return {
      items: mine.flatMap((p) => [
        {
          providerPostId: p.id,
          metric: 'impressions',
          value: metricValues.impressions,
          collectedAt,
        },
        { providerPostId: p.id, metric: 'likes', value: metricValues.likes, collectedAt },
      ]),
      next_cursor: null,
    };
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://mock');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/oauth/authorize') {
      const q = url.searchParams;
      const redirectUri = q.get('redirect_uri');
      const state = q.get('state');
      if (!redirectUri || !state || q.get('response_type') !== 'code' || !q.get('client_id')) {
        return json(res, 400, { error: 'invalid_request' });
      }
      if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) {
        return json(res, 400, {
          error: 'invalid_request',
          error_description: 'PKCE S256 required',
        });
      }
      const target = new URL(redirectUri);
      target.searchParams.set('state', state);
      if (q.get('mock_deny') === '1') {
        target.searchParams.set('error', 'access_denied');
      } else {
        const code = `code_${rand()}`;
        codes.set(code, {
          challenge: q.get('code_challenge') ?? '',
          redirectUri,
          account: q.get('mock_account') || 'acct-default',
          scope: q.get('scope') ?? '',
        });
        target.searchParams.set('code', code);
      }
      res.writeHead(302, { location: target.toString() });
      return void res.end();
    }

    if (method === 'POST' && path === '/oauth/token') {
      if (tokenDelayMs > 0) await new Promise((r) => setTimeout(r, tokenDelayMs));
      const b = await readBody(req);
      if (b.grant_type === 'authorization_code') {
        const c = b.code ? codes.get(b.code) : undefined;
        if (b.code) codes.delete(b.code); // single use
        const verifier = b.code_verifier ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (!c || c.redirectUri !== b.redirect_uri || c.challenge !== challenge) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        revoked.delete(c.account);
        return json(res, 200, issue(c.account, c.scope));
      }
      if (b.grant_type === 'refresh_token') {
        const rt = b.refresh_token ?? '';
        const g = refresh.get(rt);
        if (!g || usedRefresh.has(rt) || revoked.has(g.account)) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        usedRefresh.add(rt); // rotation: the old refresh token dies on first use
        refreshGrants += 1;
        return json(res, 200, issue(g.account, g.scope));
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }

    if (method === 'POST' && path === '/oauth/revoke') {
      const b = await readBody(req);
      const tok = b.token ?? '';
      const a = access.get(tok);
      if (a) access.delete(tok);
      const r = refresh.get(tok);
      if (r) usedRefresh.add(tok);
      return json(res, 200, {});
    }

    if (path.startsWith('/__control/')) {
      if (method === 'GET' && path === '/__control/state') return json(res, 200, state());
      const b = method === 'POST' ? await readBody(req) : {};
      if (path === '/__control/script') {
        const body = b as unknown as { outcomes?: PublishScenario[]; account?: string };
        const list = [...(body.outcomes ?? [])];
        if (body.account) accountQueues.set(body.account, list);
        else queue = list;
        return json(res, 200, { queued: list.length });
      }
      if (path === '/__control/metrics') {
        metricValues = {
          impressions: Number(b.impressions ?? metricValues.impressions),
          likes: Number(b.likes ?? metricValues.likes),
        };
        return json(res, 200, metricValues);
      }
      if (path === '/__control/metrics_script') {
        metricQueue = [
          ...((b as unknown as { outcomes?: ('rate_limit' | 'transient')[] }).outcomes ?? []),
        ];
        return json(res, 200, { queued: metricQueue.length });
      }
      if (path === '/__control/revoke') {
        revoked.add(String(b.account));
        return json(res, 200, {});
      }
      if (path === '/__control/ttl') {
        ttl = Number(b.seconds);
        return json(res, 200, {});
      }
      if (path === '/__control/reset') {
        reset();
        return json(res, 200, {});
      }
      return json(res, 404, { error: 'not_found' });
    }

    // ---- provider API (Bearer) ---------------------------------------------------------------------
    const account = authAccount(req);
    if (!account) return json(res, 401, { error: 'invalid_token' });

    if (method === 'GET' && path === '/v1/me') {
      return json(res, 200, {
        id: account,
        name: `Mock ${account}`,
        handle: `@${account}`,
        // the login hint `unverified-metrics-*` makes an account whose metrics capability is not verified
        type: account.startsWith('unverified-metrics-') ? 'metrics_unverified' : 'test',
      });
    }

    if (method === 'POST' && path === '/v1/posts') {
      const key = String(req.headers['idempotency-key'] ?? '');
      if (!key) return json(res, 400, { error: 'idempotency_key_required' });
      const b = await readBody(req);
      requests[key] = (requests[key] ?? 0) + 1;
      const scenario = accountQueues.get(account)?.shift() ?? queue.shift() ?? 'success';
      switch (scenario) {
        case 'transient':
          return json(res, 503, { error: 'temporarily_unavailable' });
        case 'rate_limit':
          return json(res, 429, { error: 'rate_limited' }, { 'retry-after': '2' });
        case 'invalid':
          return json(res, 422, {
            error: 'invalid_content',
            message: 'Text rejected by the provider',
          });
        case 'target_selection':
          // the grant covers several Pages: the provider cannot tell which one to publish to
          return json(res, 422, {
            error: 'target_selection_required',
            message: 'Choose the Page to publish to',
          });
        case 'uncertain_applied':
          create(key, account, b.text ?? '', true);
          return void req.socket.destroy();
        case 'uncertain_lost':
          return void req.socket.destroy();
        case 'pending': {
          const p = create(key, account, b.text ?? '', false);
          jobs.set(`job_${p.id}`, key);
          return json(res, 202, { job_id: `job_${p.id}` });
        }
        default: {
          const existed = posts.has(key);
          const p = create(key, account, b.text ?? '', true);
          return json(res, existed ? 200 : 201, {
            id: p.id,
            url: `https://mock.invalid/p/${p.id}`,
          });
        }
      }
    }

    if (method === 'GET' && path === '/v1/posts') {
      const p = posts.get(url.searchParams.get('idempotency_key') ?? '');
      if (!p || p.account !== account) return json(res, 404, { error: 'not_found' });
      if (!p.done) return json(res, 200, { status: 'processing', job_id: `job_${p.id}` });
      return json(res, 200, { id: p.id, url: `https://mock.invalid/p/${p.id}` });
    }

    const job = /^\/v1\/jobs\/(.+)$/.exec(path);
    if (method === 'GET' && job?.[1]) {
      const key = jobs.get(job[1]);
      const p = key ? posts.get(key) : undefined;
      if (!p || p.account !== account) return json(res, 404, { error: 'not_found' });
      p.done = true; // the async job completes the first time it is polled
      return json(res, 200, { status: 'done', id: p.id, url: `https://mock.invalid/p/${p.id}` });
    }

    if (method === 'GET' && path.startsWith('/v1/competitors/')) {
      const handleName = decodeURIComponent(path.slice('/v1/competitors/'.length));
      if (!handleName || handleName.startsWith('missing'))
        return json(res, 404, { error: 'not_found' });
      const seen = (competitorReads[handleName] = (competitorReads[handleName] ?? 0) + 1);
      // deterministic figures that grow with every read, so a change over time can be observed
      return json(res, 200, {
        providerProfileId: `profile_${handleName}`,
        displayName: `Competitor ${handleName}`,
        followers: 1000 + handleName.length * 10 + seen * 5,
        mediaCount: 40 + seen,
        avgLikes: 25,
        avgComments: 4,
        sampledPosts: 10,
      });
    }

    if (method === 'GET' && (path === '/v1/metrics' || path === '/v1/inbox')) {
      if (path === '/v1/metrics') {
        metricsRequests += 1;
        const next = metricQueue.shift();
        if (next === 'rate_limit') {
          return json(res, 429, { error: 'rate_limited' }, { 'retry-after': '90' });
        }
        if (next === 'transient') return json(res, 503, { error: 'temporarily_unavailable' });
        const real = postMetrics(account);
        if (real) return json(res, 200, real);
      }
      const cursor = Number(url.searchParams.get('cursor') ?? '0');
      return json(
        res,
        200,
        page(path === '/v1/metrics' ? 'metrics' : 'inbox', Number.isFinite(cursor) ? cursor : 0),
      );
    }

    return json(res, 404, { error: 'not_found' });
  }

  function state(): MockProviderState {
    return {
      creations: { ...creations },
      requests: { ...requests },
      revokedAccounts: [...revoked],
      refreshGrants,
      metricsRequests,
    };
  }
  function reset(): void {
    codes.clear();
    access.clear();
    refresh.clear();
    usedRefresh.clear();
    revoked.clear();
    posts.clear();
    jobs.clear();
    queue = [];
    accountQueues.clear();
    metricQueue = [];
    metricValues = { impressions: 100, likes: 10 };
    ttl = 3600;
    tokenDelayMs = 0;
    metricsRequests = 0;
    for (const k of Object.keys(competitorReads)) delete competitorReads[k];
    refreshGrants = 0;
    creations = {};
    requests = {};
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: 'mock_failure' });
      else res.end();
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', resolve),
  );
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    url: `http://${opts.host ?? '127.0.0.1'}:${port}`,
    state,
    reset,
    script: (o, account) => {
      if (account) accountQueues.set(account, [...o]);
      else queue = [...o];
    },
    revokeAccount: (a) => {
      revoked.add(a);
    },
    setMetricValues: (v) => {
      metricValues = { ...metricValues, ...v };
    },
    scriptMetrics: (o) => {
      metricQueue = [...o];
    },
    setTokenDelayMs: (ms) => {
      tokenDelayMs = ms;
    },
    setAccessTokenTtlSeconds: (s) => {
      ttl = s;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
