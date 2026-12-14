'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { InboxItem, InboxUpdate } from '../../../../lib/api/studio-inbox';
import { getStudioInboxApi } from '../../../../lib/api/studio-inbox.server';

/** Closes, reopens or assigns an inbox item (the API re-checks the permission and the brand scope). */
export async function updateInboxItemAction(
  id: string,
  expectedVersion: number,
  change: InboxUpdate,
): Promise<ActionResult<InboxItem>> {
  return toActionResult(async () =>
    (await getStudioInboxApi()).update(id, expectedVersion, change),
  );
}
