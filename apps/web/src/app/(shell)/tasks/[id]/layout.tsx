import type { ReactNode } from 'react';
import { getTasksApi } from '../../../../lib/api/tasks.server';
import { notFoundOnDocumentLoad } from '../../../../lib/hard-404';
import { load } from '../../projects/load';

/** Real HTTP 404 for an unknown task on document requests (lib/hard-404.ts); the copy comes from ../not-found.tsx. */
export default async function TaskLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(
    async () => (await load(async () => (await getTasksApi()).getTask(id))).kind === 'notFound',
  );
  return children;
}
