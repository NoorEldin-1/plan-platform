#!/usr/bin/env node
// A stand-in for the One OS API, for tests only. It keeps the contract Plane relies on (docs/integrations.md) in memory
// and lets a test play the part of One OS: publish a post, let one fail, move it, go down.
//
//   node scripts/one-os-mock.mjs [port]
//
// The key decides the workspace: `sk_test_<workspace>_<anything>`; a key ending in `_revoked` is refused.
// Test controls (no key): POST /__test/<workspace>/posts/<external_id>  merges the body into a post
//                         POST /__test/<workspace>/mode {mode}          ok | down | busy | html | reject
//                         GET  /__test/<workspace>/posts                everything the workspace has
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export async function startOneOsMock(port = 0) {
  /** @type {Map<string, {mode: string, posts: Map<string, any>, calls: any[]}>} */
  const spaces = new Map();
  const space = (id) => {
    if (!spaces.has(id)) spaces.set(id, { mode: 'ok', posts: new Map(), calls: [] });
    return spaces.get(id);
  };
  let seq = 0;
  let clock = 0;
  // Always later than the last one, so the order of changes is certain, and never ahead by more than a few ms.
  const stamp = () => new Date((clock = Math.max(clock + 1, Date.now()))).toISOString();
  const view = (p) => ({
    id: p.id,
    external_id: p.external_id,
    url: `https://one-os.example/posts/${p.id}`,
    status: p.status,
    scheduled_at: p.scheduled_at,
    design_url: p.design_url,
    updated_at: p.updated_at,
    channels: p.channels,
  });
  const merge = (old, sent) => ({
    ...old,
    ...sent,
    status: sent.scheduled_at ? 'scheduled' : 'draft',
    channels: (sent.channels ?? []).map((c) => ({
      status: 'pending',
      ...(old?.channels ?? []).find((x) => x.channel === c.channel),
      ...c,
    })),
    updated_at: stamp(),
  });

  const server = createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const fail = (status, code, message) => send(status, { error: { code, message } });
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://mock');
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      let body = {};
      try {
        if (raw) body = JSON.parse(raw);
      } catch {
        return fail(400, 'bad_json', 'Not JSON');
      }
      if (parts[0] === '__test') {
        const s = space(parts[1]);
        if (parts[2] === 'mode') s.mode = body.mode;
        else if (parts[2] === 'posts' && parts[3]) {
          const p = [...s.posts.values()].find((x) => x.external_id === parts[3]);
          if (!p) return fail(404, 'not_found', 'No such post');
          Object.assign(p, body, { updated_at: stamp() });
        }
        return send(200, { posts: [...s.posts.values()], calls: s.calls, mode: s.mode });
      }
      const key = /^Bearer (sk_test_([a-z0-9-]+)_\S+)$/i.exec(req.headers.authorization ?? '');
      if (!key || key[1].endsWith('_revoked')) return fail(401, 'unauthorized', 'Unknown key');
      const s = space(key[2]);
      s.calls.push({ method: req.method, path: url.pathname, body });
      if (s.mode === 'down') return fail(503, 'down', 'Maintenance');
      if (s.mode === 'busy') return fail(429, 'busy', 'Slow down');
      if (s.mode === 'html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<!doctype html><title>Sign in</title>');
      }
      if (parts[0] !== 'v1') return fail(404, 'not_found', 'No such route');
      if (req.method === 'GET' && parts[1] === 'me')
        return send(200, { workspace: { id: `ws_${key[2]}`, name: `Workspace ${key[2]}` } });
      if (parts[1] !== 'posts') return fail(404, 'not_found', 'No such route');
      if (!parts[2] && req.method === 'POST') {
        if (s.mode === 'reject') return fail(422, 'too_long', 'The text is too long for X');
        const known = [...s.posts.values()].find(
          (p) => p.external_id === body.external_id && p.status !== 'deleted',
        );
        if (known) return send(200, view(known));
        const p = merge({ id: `os_${++seq}` }, body);
        s.posts.set(p.id, p);
        return send(201, view(p));
      }
      if (!parts[2] && req.method === 'GET') {
        const since = url.searchParams.get('updated_since') ?? '';
        const limit = Number(url.searchParams.get('limit') ?? 100);
        const from = Number(url.searchParams.get('cursor') ?? 0);
        const all = [...s.posts.values()]
          .filter((p) => p.updated_at >= since)
          .sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));
        const more = from + limit < all.length;
        return send(200, {
          items: all.slice(from, from + limit).map(view),
          next_cursor: more ? String(from + limit) : null,
        });
      }
      const p = s.posts.get(parts[2]);
      if (!p || p.status === 'deleted') return fail(404, 'not_found', 'No such post');
      if (req.method === 'PATCH') {
        if (s.mode === 'reject') return fail(422, 'too_long', 'The text is too long for X');
        s.posts.set(p.id, merge(p, body));
        return send(200, view(s.posts.get(p.id)));
      }
      if (req.method === 'DELETE') {
        if (p.status === 'published') return fail(409, 'published', 'Already published');
        Object.assign(p, { status: 'deleted', updated_at: stamp() });
        return send(204);
      }
      return req.method === 'GET' ? send(200, view(p)) : fail(405, 'method', 'Not allowed');
    });
  });
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(port, '127.0.0.1', () => ok(undefined));
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    space,
    /** One OS changes a post. */
    set(workspace, externalId, change) {
      const p = [...space(workspace).posts.values()].find((x) => x.external_id === externalId);
      if (!p) throw new Error(`no post ${externalId}`);
      Object.assign(p, change, { updated_at: stamp() });
      return p;
    },
    close: () => new Promise((ok) => server.close(() => ok(undefined))),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await startOneOsMock(Number(process.argv[2] ?? 4910));
  console.log(`One OS mock on ${url}`);
}
