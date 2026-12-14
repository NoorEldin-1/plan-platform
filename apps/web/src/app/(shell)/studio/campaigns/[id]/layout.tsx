import type { ReactNode } from 'react';
import { getStudioApi } from '../../../../../lib/api/studio.server';
import { OrgApiError } from '../../../../../lib/api/org';
import { notFoundOnDocumentLoad } from '../../../../../lib/hard-404';

/** Real HTTP 404 for an unknown Campaign on document requests (lib/hard-404.ts); 403 stays the page's own state. */
export default async function CampaignLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(async () => {
    try {
      await (await getStudioApi()).getCampaign(id);
      return false;
    } catch (e) {
      return e instanceof OrgApiError && e.status === 404;
    }
  });
  return children;
}
