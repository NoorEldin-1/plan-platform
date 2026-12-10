'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { hasPermission, type PermissionRequirement } from './permissions';
import type { Session } from './session-model';

const SessionContext = createContext<Session | null>(null);

/** Hands the server-resolved session (from `src/lib/session.ts`) to client components. */
export function SessionProvider({
  session,
  children,
}: {
  session: Session | null;
  children: ReactNode;
}) {
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession must be used inside <SessionProvider>');
  return s;
}

export interface PermissionsApi {
  role: Session['role'];
  permissions: readonly string[];
  /** True when no permission is required or ANY of the given permissions is granted. */
  can: (required: PermissionRequirement) => boolean;
}

/**
 * Permission checks for the UI (nav, guards, conditional actions). Backed by the mock session until task 1.7;
 * server-side authorization remains the source of truth.
 */
export function usePermissions(): PermissionsApi {
  const { role, permissions } = useSession();
  return useMemo(
    () => ({ role, permissions, can: (required) => hasPermission(permissions, required) }),
    [role, permissions],
  );
}
