import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { isDevToolsEnabled } from '../../lib/dev-tools';
import { getSession } from '../../lib/session';

/**
 * Dev/demo-only routes (design-system gallery). Same shell as the real app, but the whole group is a 404 unless
 * dev tools are enabled. The gate runs before the session check so production answers 404, not a /login redirect.
 */
export default async function DevLayout({ children }: { children: ReactNode }) {
  if (!isDevToolsEnabled()) notFound();
  await getSession();
  return <AppShell>{children}</AppShell>;
}
