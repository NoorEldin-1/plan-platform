// Chat under load and under failures (called by run.mjs --chat): two API instances, 200 sockets of 60 people in 200
// channels with 200k old messages, a sustained stream of messages into 20 of them.
//
//   1. steady: nothing breaks. Every socket gets every message exactly once; latencies are held to CHAT_TARGETS.
//   2. chaos: the same stream while access tokens live 45 s, each API instance is killed and started again and Valkey is
//      restarted. The clients do what the web app does (send again with the same clientId, connect again with a new
//      token, ask for the changes since the last one they have). In the end nothing is lost, doubled or out of order.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PERF_PASSWORD, percentile, vuOwnerEmail } from './lib.mjs';

export const CHAT_TARGETS = Object.freeze({
  deliveryP95Ms: 250,
  deliveryP99Ms: 600,
  sendP95Ms: 120,
  readP95Ms: 80,
});
export const CHAT_LOAD = Object.freeze({
  sockets: 200,
  people: 60,
  channels: 200,
  busyChannels: 20,
  oldMessages: 200_000,
  perSecond: 20,
});

const channelId = (n) => `md5('perf:chat:' || ${n})::uuid`;
const memberUser = (n) => `md5('perf:user:a:' || ${n})::uuid`;

/** Half of the history is in the first channel: the page of a very long conversation is measured too. */
export async function seedChat(su, org) {
  const { people, channels, oldMessages } = CHAT_LOAD;
  const inFirst = oldMessages / 2;
  const inOthers = inFirst / (channels - 1);
  const client = await su.connect();
  try {
    await client.query("SET session_replication_role = 'replica'; SET synchronous_commit = off");
    await client.query(`
      INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES ('${org}', 'chat', true)
      ON CONFLICT (organization_id, key) DO UPDATE SET enabled = true`);
    await client.query(`
      INSERT INTO chat_messages (organization_id, channel_id, seq, root_no, change_no, author_user_id, client_id, body,
                                 body_text, created_at)
      SELECT '${org}', ${channelId('c')}, s, s, s, ${memberUser(`(1 + s % ${people})`)}, gen_random_uuid(),
             jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph',
               'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'old message ' || s))))),
             'old message ' || s, now() - interval '1 day' - make_interval(secs => ${inFirst} - s)
        FROM generate_series(1, ${channels}) c,
             LATERAL generate_series(1, CASE WHEN c = 1 THEN ${inFirst} ELSE ${Math.floor(inOthers)} END) s`);
    await client.query(`
      INSERT INTO chat_channels (id, organization_id, kind, visibility, name, created_by_user_id, last_seq, root_count,
                                 last_change, last_message_at)
      SELECT ${channelId('c')}, '${org}', 'channel', 'private', 'load-' || c, ${memberUser('1')}, m.n, m.n, m.n,
             now() - interval '1 day'
        FROM generate_series(1, ${channels}) c,
             LATERAL (SELECT count(*)::int AS n FROM chat_messages x
                       WHERE x.organization_id = '${org}' AND x.channel_id = ${channelId('c')}) m`);
    await client.query(`
      INSERT INTO chat_channel_members (organization_id, channel_id, user_id, last_read_seq, read_root_no)
      SELECT '${org}', c.id, ${memberUser('u')}, c.last_seq / 2, c.last_seq / 2
        FROM chat_channels c, generate_series(1, ${people}) u
       WHERE c.organization_id = '${org}' AND c.name LIKE 'load-%'`);
    await client.query("SET session_replication_role = 'origin'");
    await client.query('ANALYZE chat_messages, chat_channels, chat_channel_members');
    const { rows } = await client.query(
      `SELECT id::text AS id FROM chat_channels WHERE organization_id = $1 AND name LIKE 'load-%'
        ORDER BY substr(name, 6)::int`,
      [org],
    );
    return rows.map((r) => r.id);
  } finally {
    client.release(true);
  }
}

/** Password-grant tokens, one per person, renewed shortly before they end. */
function createTokens({ issuer, clientId, clientSecret }) {
  const cache = new Map();
  const login = async (email) => {
    const res = await fetch(`${issuer}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'password',
        client_id: clientId,
        client_secret: clientSecret,
        username: email,
        password: PERF_PASSWORD,
        scope: 'openid email profile',
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json();
    if (!body.access_token) throw new Error(`login ${email}: HTTP ${res.status}`);
    return { token: body.access_token, until: Date.now() + (body.expires_in - 8) * 1000 };
  };
  return {
    async get(person) {
      const email = vuOwnerEmail(person);
      const hit = cache.get(email);
      if (hit && hit.until > Date.now()) return (await hit.login).token;
      const entry = { until: Date.now() + 20_000, login: login(email) };
      cache.set(email, entry);
      try {
        entry.until = (await entry.login).until;
      } catch (err) {
        cache.delete(email);
        throw err;
      }
      return (await entry.login).token;
    },
    clear: () => cache.clear(),
  };
}

export async function runChatLoad({
  root,
  org,
  su,
  apis,
  oidc,
  steadySeconds,
  chaosSeconds,
  /** [{ atSecond, name, run }] during the chaos phase. */
  failures,
  shortTokens,
  log,
}) {
  const { io } = createRequire(join(root, 'apps/web/package.json'))('socket.io-client');
  const channels = await seedChat(su, org);
  const busy = channels.slice(0, CHAT_LOAD.busyChannels);
  log(`chat: ${channels.length} channels and ${CHAT_LOAD.oldMessages} messages seeded`);
  const tokens = createTokens(oidc);

  const call = async (person, api, method, path, body) => {
    const started = performance.now();
    const res = await fetch(`${apis[api % apis.length]}/api/v1/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await tokens.get(person)}`,
        'x-org-id': org,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    return {
      status: res.status,
      body: text ? JSON.parse(text) : null,
      ms: performance.now() - started,
    };
  };

  /** Sent messages by clientId: { at, channel, seq } (seq once the server answered). */
  const sent = new Map();
  const delivery = [];
  const sends = [];
  const reads = { page: [], channels: [] };
  const problems = [];
  let phase = 'steady';
  let reconnects = 0;
  let running = true;

  // ---- sockets -------------------------------------------------------------------------------------------
  const clients = Array.from({ length: CHAT_LOAD.sockets }, (_, i) => ({
    i,
    person: 1 + (i % CHAT_LOAD.people),
    /** The conversation on the screen of this client: the one it catches up after a lost connection. */
    open: busy[i % busy.length],
    since: null,
    /** Change numbers received after `since`. */
    recent: [],
    waiting: false,
    pushes: new Map(),
    seen: new Map(),
    live: false,
    socket: null,
    tries: 0,
  }));
  const take = (c, m) => {
    const known = c.seen.get(m.id);
    if (known && known.changeNo >= m.changeNo) return;
    c.seen.set(m.id, { seq: m.seq, clientId: m.clientId, changeNo: m.changeNo });
    c.recent.push(m.changeNo);
  };
  const catchUp = async (c) => {
    for (let k = 0; k < 20 && running; k++) {
      try {
        const r = await call(
          c.person,
          c.i + k,
          'GET',
          `chat/channels/${c.open}/changes?since=${c.since}`,
        );
        if (r.status === 200) {
          if (r.body.reset) {
            // Away for long: the app loads pages again; here everything since is read page by page. Nothing is edited
            // in this run, so change numbers and message numbers move together.
            const start = first.get(c.open);
            let after = start.last_seq + (c.since - start.last_change);
            for (;;) {
              const p = await call(
                c.person,
                c.i + k,
                'GET',
                `chat/channels/${c.open}/messages?after=${after}&limit=100`,
              );
              if (p.status !== 200) throw new Error(`page ${p.status}`);
              p.body.items.forEach((m) => take(c, m));
              if (!p.body.hasMore) break;
              after = p.body.items.at(-1).seq;
            }
          } else r.body.items.forEach((m) => take(c, m));
          c.since = Math.max(c.since, r.body.lastChange);
          return;
        }
      } catch {
        // that instance is down: the next try asks the other one
      }
      await sleep(250 * (k + 1));
    }
    if (running) problems.push(`client ${c.i}: could not catch up`);
  };
  /** Moves the position over everything received in a row; a hole that stays is asked for, like the app does. */
  const follow = (c) => {
    const have = new Set(c.recent);
    while (have.has(c.since + 1)) c.since += 1;
    c.recent = c.recent.filter((k) => k > c.since);
    if (c.recent.length === 0 || c.waiting) return;
    c.waiting = true;
    setTimeout(() => {
      c.waiting = false;
      if (c.recent.some((k) => k > c.since) && c.live) void catchUp(c).then(() => follow(c));
    }, 500);
  };
  const connect = async (c) => {
    if (!running) return;
    c.tries += 1;
    let token;
    try {
      token = await tokens.get(c.person);
    } catch {
      setTimeout(() => void connect(c), 1000);
      return;
    }
    const socket = io(apis[(c.i + c.tries) % apis.length], {
      path: '/realtime',
      transports: ['websocket'],
      auth: { token, orgId: org },
      reconnection: false,
      forceNew: true,
      timeout: 5000,
    });
    c.socket = socket;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      c.live = false;
      socket.disconnect();
      if (!running) return;
      reconnects += 1;
      setTimeout(() => void connect(c), 300 + Math.random() * 1200);
    };
    socket.on('disconnect', end);
    socket.on('connect_error', end);
    socket.on('chat.message', (m) => {
      const s = sent.get(m.clientId);
      if (s && s.phase === 'steady') delivery.push(performance.now() - s.at);
      c.pushes.set(m.id, (c.pushes.get(m.id) ?? 0) + 1);
      if (m.channelId !== c.open) return;
      take(c, m);
      follow(c);
    });
    socket.on('connect', () => {
      socket.timeout(5000).emit('subscribe', { type: 'chat', id: org }, (err, ack) => {
        if (err || !ack?.ok) return end();
        void catchUp(c).then(() => {
          if (!ended) c.live = true;
        });
      });
    });
  };
  const allLive = async (seconds, what) => {
    for (let t = 0; t < seconds * 4; t++) {
      if (clients.every((c) => c.live)) return;
      await sleep(250);
    }
    problems.push(`${what}: ${clients.filter((c) => !c.live).length} sockets not connected`);
  };

  // ---- the stream ----------------------------------------------------------------------------------------
  let n = 0;
  const pending = new Set();
  const sendOne = () => {
    const i = n++;
    const person = 1 + (i % CHAT_LOAD.people);
    const channel = busy[(i * 7) % busy.length];
    const clientId = randomUUID();
    const entry = { at: performance.now(), channel, phase, seq: null };
    sent.set(clientId, entry);
    const body = {
      clientId,
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: `load ${i} رسالة` }] }],
      },
    };
    const work = (async () => {
      const deadline = Date.now() + 90_000;
      for (let k = 0; Date.now() < deadline; k++) {
        try {
          const r = await call(person, i + k, 'POST', `chat/channels/${channel}/messages`, body);
          if (r.status === 201) {
            entry.seq = r.body.seq;
            if (entry.phase === 'steady') sends.push(r.ms);
            return;
          }
          if (entry.phase === 'steady')
            problems.push(`send answered HTTP ${r.status} while nothing was broken`);
          if (r.status === 401) tokens.clear();
        } catch {
          // no answer: the same clientId again, to the other instance
          if (entry.phase === 'steady')
            problems.push('a send got no answer while nothing was broken');
        }
        await sleep(Math.min(2000, 200 * 2 ** k));
      }
      problems.push(`message ${i} was never accepted`);
    })();
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };
  const stream = async (seconds, events = []) => {
    const started = Date.now();
    const total = seconds * CHAT_LOAD.perSecond;
    const todo = [...events];
    for (let i = 0; i < total; i++) {
      const due = started + (i * 1000) / CHAT_LOAD.perSecond;
      if (due > Date.now()) await sleep(due - Date.now());
      if (todo[0] && Date.now() - started >= todo[0].atSecond * 1000) {
        const event = todo.shift();
        log(`chat: ${event.name}`);
        void Promise.resolve(event.run()).catch((e) =>
          problems.push(`${event.name}: ${e.message}`),
        );
      }
      sendOne();
    }
    await Promise.all(pending);
  };
  /** What people do besides: open a conversation, load the list. */
  const reader = async () => {
    for (let i = 0; phase === 'steady' && running; i++) {
      const person = 1 + (i % CHAT_LOAD.people);
      const page = await call(
        person,
        i,
        'GET',
        `chat/channels/${i % 3 ? channels[i % channels.length] : channels[0]}/messages?limit=50`,
      ).catch(() => ({ status: 0 }));
      const list = await call(person, i, 'GET', 'chat/channels').catch(() => ({ status: 0 }));
      if (page.status !== 200 || list.status !== 200)
        problems.push(`reading answered ${page.status}/${list.status}`);
      else {
        reads.page.push(page.ms);
        reads.channels.push(list.ms);
      }
      await sleep(200);
    }
  };

  const startAt = await su.query(
    'SELECT id::text AS id, last_seq, last_change FROM chat_channels WHERE id = ANY($1::uuid[])',
    [busy],
  );
  const first = new Map(startAt.rows.map((r) => [r.id, r]));
  for (const c of clients) c.since = first.get(c.open).last_change;

  for (const c of clients) {
    void connect(c);
    await sleep(20);
  }
  await allLive(60, 'start');
  // Warm up: the first requests of a fresh process compile and fill caches.
  await stream(5);
  sent.clear();
  delivery.length = 0;
  sends.length = 0;
  clients.forEach((c) => c.pushes.clear());
  await sleep(1500);
  clients.forEach((c) => c.pushes.clear());

  log(`chat: steady, ${steadySeconds}s at ${CHAT_LOAD.perSecond} messages a second`);
  const reading = reader();
  await stream(steadySeconds);
  await sleep(2000);
  const steadyCount = sent.size;
  const disturbed = reconnects;
  for (const c of clients) {
    const doubled = [...c.pushes.values()].filter((k) => k > 1).length;
    if (c.pushes.size !== steadyCount || doubled)
      problems.push(
        `steady: client ${c.i} got ${c.pushes.size}/${steadyCount} messages, ${doubled} doubled`,
      );
  }
  phase = 'chaos';
  await reading;

  log(`chat: chaos, ${chaosSeconds}s`);
  await shortTokens();
  tokens.clear();
  await stream(chaosSeconds, failures);
  await allLive(60, 'after the failures');
  // One last message per conversation, then everything must be equal everywhere.
  await stream(2);
  await sleep(3000);

  const { rows } = await su.query(
    `SELECT channel_id::text AS channel, seq, client_id::text AS client FROM chat_messages
      WHERE channel_id = ANY($1::uuid[]) ORDER BY channel_id, seq`,
    [busy],
  );
  const stored = new Map(busy.map((id) => [id, []]));
  for (const r of rows) if (r.seq > first.get(r.channel).last_seq) stored.get(r.channel).push(r);
  const everything = [...stored.values()].flat();
  const copies = new Map();
  for (const r of everything) copies.set(r.client, (copies.get(r.client) ?? 0) + 1);
  const lost = [...sent.keys()].filter((id) => !copies.has(id)).length;
  const doubled = [...copies.values()].filter((k) => k > 1).length;
  if (lost) problems.push(`${lost} accepted messages are not in the database`);
  if (doubled) problems.push(`${doubled} messages are stored twice`);
  for (const [id, list] of stored) {
    const start = first.get(id).last_seq;
    if (list.some((r, i) => r.seq !== start + 1 + i)) problems.push(`gap in the numbers of ${id}`);
  }
  let differing = 0;
  for (const c of clients) {
    const mine = [...c.seen.values()].sort((a, b) => a.seq - b.seq).map((m) => m.clientId);
    const real = stored.get(c.open).map((r) => r.client);
    if (mine.length !== real.length || mine.some((id, i) => id !== real[i])) differing += 1;
  }
  if (differing) problems.push(`${differing} clients do not show what is stored`);
  running = false;
  clients.forEach((c) => c.socket?.disconnect());

  const stat = (v) => ({
    count: v.length,
    p50: percentile(v, 50),
    p95: percentile(v, 95),
    p99: percentile(v, 99),
  });
  const T = CHAT_TARGETS;
  const measured = {
    delivery: stat(delivery),
    send: stat(sends),
    page: stat(reads.page),
    channels: stat(reads.channels),
  };
  const checks = [
    ['Delivery p95', measured.delivery.p95, T.deliveryP95Ms],
    ['Delivery p99', measured.delivery.p99, T.deliveryP99Ms],
    ['Send p95', measured.send.p95, T.sendP95Ms],
    ['Message page p95', measured.page.p95, T.readP95Ms],
    ['Channel list p95', measured.channels.p95, T.readP95Ms],
  ].map(([name, value, target]) => ({ name, value, target, pass: value > 0 && value < target }));
  const ok = problems.length === 0 && checks.every((c) => c.pass);
  const markdown = [
    `# Chat under load: ${ok ? 'pass' : 'FAIL'}`,
    '',
    `${CHAT_LOAD.sockets} sockets on ${apis.length} API instances, ${CHAT_LOAD.channels} channels, ${CHAT_LOAD.oldMessages} old messages, ${CHAT_LOAD.perSecond} messages a second.`,
    '',
    '| Measure (steady) | ms | Target | Result |',
    '| --- | --- | --- | --- |',
    ...checks.map(
      (c) => `| ${c.name} | ${c.value.toFixed(1)} | < ${c.target} | ${c.pass ? 'pass' : 'FAIL'} |`,
    ),
    '',
    `Steady: ${steadyCount} messages, ${measured.delivery.count} deliveries, ${disturbed} lost connections.`,
    `In all: ${sent.size} messages, ${lost} lost, ${doubled} doubled, ${differing} clients out of step, ${reconnects} reconnections.`,
    '',
    ...(problems.length ? ['## Problems', '', ...problems.slice(0, 40).map((p) => `- ${p}`)] : []),
  ].join('\n');
  return { ok, markdown, result: { measured, checks, problems, reconnects, sent: sent.size } };
}
