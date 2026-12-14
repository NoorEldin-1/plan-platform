import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { getContentApi } from '../../../../../lib/api/content.server';
import { notFoundOnDocumentLoad } from '../../../../../lib/hard-404';
import { OrgApiError } from '../../../../../lib/api/org';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Real HTTP 404 for a malformed id always, and for an unknown post on document requests (lib/hard-404.ts). */
export default async function PostLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  await notFoundOnDocumentLoad(async () => {
    try {
      await (await getContentApi()).getPost(id);
      return false;
    } catch (e) {
      return e instanceof OrgApiError && e.status === 404;
    }
  });
  return children;
}
