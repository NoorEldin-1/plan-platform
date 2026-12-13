import type { Member, OrgTransport, Page } from './org';
import { createCaller } from './studio';

/**
 * Active members for the brand member picker (first page of 100). Throws when the caller may not list members, so
 * the page can say why the picker is missing instead of hiding it.
 */
export async function listAllMembers(
  transport: OrgTransport,
): Promise<{ membershipId: string; displayName: string }[]> {
  const page = await createCaller(transport)<Page<Member>>(
    'GET',
    '/members?status=active&limit=100',
  );
  return page.items.map((m) => ({ membershipId: m.id, displayName: m.displayName }));
}
