import type { ReactNode } from 'react';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { notFoundOnDocumentLoad } from '../../../../lib/hard-404';
import { load } from '../load';

/**
 * Real HTTP 404 for an unknown project (and every sub-page of it) on document requests (lib/hard-404.ts); the copy
 * comes from ../not-found.tsx. A project the caller may not see is also a 404 (the API does not tell them apart).
 */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(
    async () =>
      (await load(async () => (await getProjectsApi()).getProject(id))).kind === 'notFound',
  );
  return children;
}
