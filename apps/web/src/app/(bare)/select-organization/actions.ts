'use server';

import type { Organization } from '../../../lib/api/org';
import { toActionResult, type ActionResult } from '../../../lib/api/org';
import { getOrgApi } from '../../../lib/api/org.server';

/** Creates an organization with the session's token; the API checks that the caller is an owner. */
export async function createOrganizationAction(name: string): Promise<ActionResult<Organization>> {
  return toActionResult(async () => (await getOrgApi()).createOrganization({ name }));
}
