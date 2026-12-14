import type { ReactNode } from 'react';
import { notFoundOnDocumentLoad } from '../../../../lib/hard-404';
import { getGoalsApi } from '../../../../lib/api/workspace.server';
import { load } from '../../projects/load';

/** Real HTTP 404 for an unknown objective on document requests (lib/hard-404.ts). */
export default async function GoalLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(
    async () => (await load(async () => (await getGoalsApi()).get(id))).kind === 'notFound',
  );
  return children;
}
