import { describe, expect, it, vi } from 'vitest';
import { createInviteApi, maskEmail, obviouslyDifferentAccount } from './api';

const preview = {
  status: 'pending',
  organization: { name: 'Org A' },
  invitedBy: { name: 'Owner A' },
  role: { key: 'employee', name: 'Employee' },
  scope: { type: 'department', name: 'Operations' },
  email: 'n•••@orga.test',
  expiresAt: '2026-12-17T00:00:00.000Z',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('mask / account comparison', () => {
  it('masks like the API', () => {
    expect(maskEmail('newhire@orga.test')).toBe('n•••@orga.test');
    expect(maskEmail('نور@orga.test')).toBe('ن•••@orga.test');
    expect(maskEmail('nope')).toBe('•••');
  });
  it('flags only an obviously different account', () => {
    expect(obviouslyDifferentAccount('NewHire@OrgA.test', 'n•••@orga.test')).toBe(false);
    expect(obviouslyDifferentAccount('sarah@nile.agency', 'n•••@orga.test')).toBe(true);
    expect(obviouslyDifferentAccount('nobody@orga.test', 'n•••@orga.test')).toBe(false); // same mask: the API decides
  });
});

describe('createInviteApi.preview', () => {
  it('returns the preview, calling the public endpoint without credentials', async () => {
    const fetchImpl = vi.fn(async () => json(200, preview));
    const api = createInviteApi('http://api/api/v1', fetchImpl as unknown as typeof fetch);
    expect(await api.preview('tok_en/../x')).toEqual({ kind: 'ok', preview });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/api/v1/invites/tok_en%2F..%2Fx');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
  });

  it('maps 404 to not_found and everything else to unavailable', async () => {
    const make = (res: () => Promise<Response>) =>
      createInviteApi('http://api', vi.fn(res) as unknown as typeof fetch);
    expect(
      await make(async () => json(404, { error: { code: 'INVITATION_NOT_FOUND' } })).preview('t'),
    ).toEqual({ kind: 'not_found' });
    expect(await make(async () => json(500, {})).preview('t')).toEqual({ kind: 'unavailable' });
    expect(await make(async () => json(429, {})).preview('t')).toEqual({ kind: 'unavailable' });
    expect(await make(async () => json(200, { nonsense: true })).preview('t')).toEqual({
      kind: 'unavailable',
    });
    expect(
      await make(async () => {
        throw new Error('down');
      }).preview('t'),
    ).toEqual({ kind: 'unavailable' });
  });
});

describe('createInviteApi forwarding headers', () => {
  const forward = { 'x-internal-proxy-secret': 'S'.repeat(40), 'x-plan-client-ip': '203.0.113.9' };

  it('adds the visitor address and the internal secret to every call', async () => {
    const fetchImpl = vi.fn(async () => json(200, preview));
    const api = createInviteApi('http://api', fetchImpl as unknown as typeof fetch, forward);
    await api.preview('tok');
    await api.accept('AT', 'tok');
    for (const [, init] of fetchImpl.mock.calls as unknown as [string, RequestInit][]) {
      expect(init.headers).toMatchObject(forward);
    }
  });

  it('can never be used to override the credentials of the call itself', async () => {
    const fetchImpl = vi.fn(async () => json(200, {}));
    const api = createInviteApi('http://api', fetchImpl as unknown as typeof fetch, {
      ...forward,
      authorization: 'Bearer evil',
    });
    await api.accept('AT', 'tok');
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer AT');
  });

  it('adds nothing by default', async () => {
    const fetchImpl = vi.fn(async () => json(200, preview));
    await createInviteApi('http://api', fetchImpl as unknown as typeof fetch).preview('tok');
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.stringify(init.headers)).not.toMatch(/x-internal-proxy-secret|x-plan-client-ip/);
  });
});

describe('createInviteApi.accept / create', () => {
  it('sends the bearer token and returns failures as data', async () => {
    const fetchImpl = vi.fn(async () =>
      json(403, { error: { code: 'INVITATION_EMAIL_MISMATCH', message: 'different' } }),
    );
    const api = createInviteApi('http://api', fetchImpl as unknown as typeof fetch);
    expect(await api.accept('AT', 'tok')).toEqual({
      ok: false,
      error: { status: 403, code: 'INVITATION_EMAIL_MISMATCH', message: 'different' },
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/invites/tok/accept');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer AT');
  });

  it('creates under the selected organization header', async () => {
    const fetchImpl = vi.fn(async () =>
      json(201, { id: 'i', email: 'a@b.co', inviteLink: 'http://x/invites/t', expiresAt: 'z' }),
    );
    const api = createInviteApi('http://api', fetchImpl as unknown as typeof fetch);
    const r = await api.create('AT', 'org-1', { email: 'a@b.co', roleId: 'r' });
    expect(r.ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/organizations/org-1/invitations');
    expect((init.headers as Record<string, string>)['x-org-id']).toBe('org-1');
    expect(JSON.parse(init.body as string)).toEqual({ email: 'a@b.co', roleId: 'r' });
  });

  it('reports an unreachable API as 503', async () => {
    const api = createInviteApi('http://api', (async () => {
      throw new Error('down');
    }) as unknown as typeof fetch);
    expect(await api.accept('AT', 't')).toMatchObject({
      ok: false,
      error: { status: 503, code: 'UNAVAILABLE' },
    });
  });
});
