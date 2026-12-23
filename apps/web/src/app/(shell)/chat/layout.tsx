import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { isUuid } from '../../../lib/auth/api';
import { requireFeatureOr404 } from '../../../lib/feature-guard';
import { requestUrl } from '../../../lib/request-url';

/** Above the loading boundary, so a switched-off feature or a malformed address is a real 404. */
export default async function ChatLayout({ children }: { children: ReactNode }) {
  await requireFeatureOr404('chat');
  const rest = (await requestUrl()).pathname.split('/').slice(2).filter(Boolean);
  if (rest.length > 1 || (rest.length === 1 && !isUuid(rest[0]!))) notFound();
  return children;
}
