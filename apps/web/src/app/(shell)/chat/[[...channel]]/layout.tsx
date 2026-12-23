import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { isUuid } from '../../../../lib/auth/api';
import { requireFeatureOr404 } from '../../../../lib/feature-guard';

/** Above the loading boundary, so a switched-off feature or a malformed address is a real 404. */
export default async function ChatLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ channel?: string[] }>;
}) {
  await requireFeatureOr404('chat');
  const { channel } = await params;
  if (channel && (channel.length !== 1 || !isUuid(channel[0]))) notFound();
  return children;
}
