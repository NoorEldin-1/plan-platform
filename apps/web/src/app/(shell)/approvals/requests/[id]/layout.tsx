import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { isUuid } from '../../../../../lib/auth/api';

/**
 * A malformed id is a real 404 (HTTP status included), decided before the page's loading boundary streams. An
 * unknown (well-formed) id is only known after the data is read, so it shows the 404 page from inside the boundary.
 */
export default async function RequestIdLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  return children;
}
