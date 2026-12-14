import type { ReactNode } from 'react';
import { getApprovalsApi } from '../../../../../lib/api/approvals.server';
import { notFoundOnDocumentLoad } from '../../../../../lib/hard-404';
import { load } from '../../load';

/** Real HTTP 404 for an unknown template on document requests (lib/hard-404.ts); `new` is the create form. */
export default async function TemplateLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (id !== 'new')
    await notFoundOnDocumentLoad(
      async () =>
        (await load(async () => (await getApprovalsApi()).getTemplate(id))).kind === 'notFound',
    );
  return children;
}
