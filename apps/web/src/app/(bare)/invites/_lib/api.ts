/**
 * API client for the invitation endpoints (task 1.10), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): the fetch implementation is injected so it is
 * unit-testable. Server-side wiring (session token, base URL) lives in `api.server.ts`.
 */

export type InviteStatus = 'pending' | 'accepted' | 'revoked' | 'expired';
export type InviteScopeType = 'organization' | 'workspace' | 'department' | 'project' | 'resource';

export interface InvitePreview {
  status: InviteStatus;
  organization: { name: string };
  invitedBy: { name: string } | null;
  role: { key: string; name: string };
  scope: { type: InviteScopeType; name: string | null };
  /** Masked by the API (`j•••@example.com`). */
  email: string;
  expiresAt: string;
}

export type PreviewResult =
  { kind: 'ok'; preview: InvitePreview } | { kind: 'not_found' } | { kind: 'unavailable' };

export interface AcceptedInvite {
  organizationId: string;
  organizationName: string;
  membershipId: string;
  role: { key: string; name: string };
  scope: { type: InviteScopeType; id: string | null };
}

export interface CreateInviteInput {
  email: string;
  roleId: string;
  scope?: { type: 'organization' | 'workspace' | 'department'; id?: string };
  expiresInDays?: number;
  locale?: 'en' | 'ar';
}

export interface IssuedInvite {
  id: string;
  email: string;
  inviteLink: string;
  expiresAt: string;
}

export type InviteActionResult<T> =
  { ok: true; data: T } | { ok: false; error: { status: number; code: string; message: string } };

const TIMEOUT_MS = 10_000;

/** Same masking as the API (`j•••@example.com`), used to notice an obviously different account early. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  const first = Array.from(email.slice(0, at))[0] ?? '';
  return `${first}•••${email.slice(at)}`;
}

/** True only when the signed-in e-mail certainly differs from the invited one (their masks differ). */
export function obviouslyDifferentAccount(viewerEmail: string, maskedInvited: string): boolean {
  return maskEmail(viewerEmail.trim().toLowerCase()) !== maskedInvited.trim().toLowerCase();
}

const isPreview = (v: unknown): v is InvitePreview => {
  const p = v as Partial<InvitePreview> | null;
  return (
    typeof p === 'object' &&
    p !== null &&
    typeof p.status === 'string' &&
    typeof p.organization?.name === 'string' &&
    typeof p.role?.key === 'string' &&
    typeof p.email === 'string' &&
    typeof p.expiresAt === 'string'
  );
};

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

function toFailure(
  status: number,
  body: unknown,
): { ok: false; error: { status: number; code: string; message: string } } {
  const e = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
  return {
    ok: false,
    error: { status, code: e?.code ?? `HTTP_${status}`, message: e?.message ?? 'Request failed' },
  };
}

export function createInviteApi(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  /** Server-to-API forwarding headers (visitor address + internal secret); see lib/auth/forward.ts. */
  forward: Record<string, string> = {},
) {
  const call = async (path: string, init: RequestInit): Promise<Response | null> => {
    try {
      return await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        headers: { ...forward, ...(init.headers as Record<string, string> | undefined) },
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return null;
    }
  };

  return {
    /** Public preview: only an unknown/malformed link is "not found"; any other failure is an outage. */
    async preview(token: string): Promise<PreviewResult> {
      const res = await call(`/invites/${encodeURIComponent(token)}`, {
        headers: { accept: 'application/json' },
      });
      if (!res) return { kind: 'unavailable' };
      if (res.status === 404) return { kind: 'not_found' };
      if (!res.ok) return { kind: 'unavailable' };
      const body = await readJson(res);
      return isPreview(body) ? { kind: 'ok', preview: body } : { kind: 'unavailable' };
    },

    async accept(accessToken: string, token: string): Promise<InviteActionResult<AcceptedInvite>> {
      const res = await call(`/invites/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      });
      if (!res)
        return {
          ok: false,
          error: { status: 503, code: 'UNAVAILABLE', message: 'The API is unreachable' },
        };
      const body = await readJson(res);
      if (res.ok) return { ok: true, data: body as AcceptedInvite };
      return toFailure(res.status, body);
    },

    async create(
      accessToken: string,
      orgId: string,
      input: CreateInviteInput,
    ): Promise<InviteActionResult<IssuedInvite>> {
      const res = await call(`/organizations/${encodeURIComponent(orgId)}/invitations`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'x-org-id': orgId,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
      });
      if (!res)
        return {
          ok: false,
          error: { status: 503, code: 'UNAVAILABLE', message: 'The API is unreachable' },
        };
      const body = await readJson(res);
      if (res.ok) return { ok: true, data: body as IssuedInvite };
      return toFailure(res.status, body);
    },
  };
}

export type InviteApi = ReturnType<typeof createInviteApi>;
