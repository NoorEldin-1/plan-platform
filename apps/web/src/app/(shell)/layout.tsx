import type { ReactNode } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { getSession } from '../../lib/session';

export default async function ShellLayout({ children }: { children: ReactNode }) {
  await getSession(); // signed-out visitors go to /login
  return <AppShell>{children}</AppShell>;
}
