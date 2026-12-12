/** Shapes of the API responses the web app consumes (until a generated client replaces them). */

export interface ApiMembership {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  organizationStatus: 'active' | 'suspended' | 'archived';
  membershipId: string;
  status: 'active' | 'suspended';
  roles: { key: string; name: string }[];
  memberCount: number;
}

export interface ApiMe {
  user: { id: string; email: string; displayName: string; locale: string };
  identity: { issuer: string; subject: string };
  memberships: ApiMembership[];
  activeOrganization: {
    organizationId: string;
    membershipId: string;
    membershipType: 'internal' | 'client';
    roles: { key: string; name: string }[];
    permissions: string[];
    /** Held only at a narrower scope (department, project...): offered to the UI for coarse gating, never an authorization. */
    scopedPermissions?: string[];
  } | null;
  activeOrganizationError: string | null;
}

export class ApiUnavailableError extends Error {
  override readonly name = 'ApiUnavailableError';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

/**
 * GET /me with the session's access token. `null` means the API refused the token (401): the web session
 * is over. Any other failure is an outage and must surface as an error, never as "signed out".
 */
export async function fetchMe(
  apiBaseUrl: string,
  accessToken: string,
  orgId: string | undefined,
  fetchImpl: typeof fetch = fetch,
  forward: Record<string, string> = {},
): Promise<ApiMe | null> {
  let res: Response;
  try {
    res = await fetchImpl(`${apiBaseUrl}/me`, {
      headers: {
        ...forward,
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
        ...(orgId && isUuid(orgId) ? { 'x-org-id': orgId } : {}),
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch (cause) {
    throw new ApiUnavailableError('The API is unreachable', { cause });
  }
  if (res.status === 401) return null;
  if (!res.ok) throw new ApiUnavailableError(`The API answered HTTP ${res.status}`);
  return (await res.json()) as ApiMe;
}
