import type { ReactNode } from 'react';
import { notFoundOnDocumentLoad } from '../../../../lib/hard-404';
import { getKnowledgeApi } from '../../../../lib/api/workspace.server';
import { load } from '../../projects/load';

/** Real HTTP 404 for an unknown document on document requests (lib/hard-404.ts). */
export default async function KnowledgeLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(
    async () =>
      (await load(async () => (await getKnowledgeApi()).getDocument(id))).kind === 'notFound',
  );
  return children;
}
