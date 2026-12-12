import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { PortalFrame } from '../../../components/portal/portal-frame';
import '../../../components/portal/portal.css';
import { getSession } from '../../../lib/session';

/** The client portal: its own frame, no staff navigation. Staff accounts are sent to their dashboard. */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const session = await getSession(); // signed-out visitors go to /login
  if (!session.mock && session.role !== 'client') redirect('/dashboard');
  return (
    <PortalFrame {...(session.csrfToken ? { csrfToken: session.csrfToken } : {})}>
      {children}
    </PortalFrame>
  );
}
