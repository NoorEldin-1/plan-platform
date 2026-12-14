'use client';

import { useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useTransition,
  type ReactNode,
} from 'react';

interface TaskSync {
  /** True from the moment a change was saved until the refreshed task (new version) has arrived. */
  refreshing: boolean;
  /** Re-reads the task from the server as a transition: `refreshing` stays true until the new version committed. */
  refresh: () => void;
}

const Ctx = createContext<TaskSync | null>(null);

/**
 * One refresh state for everything on the task page that saves with an expected version: the details form AND the
 * workflow panel. Without it each piece unlocked as soon as its own request returned, so an edit made right after a
 * status move was sent with the old version and raised a false "someone else changed this" conflict.
 */
export function TaskSyncProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const refresh = useCallback(() => start(() => router.refresh()), [router]);
  const value = useMemo(() => ({ refreshing, refresh }), [refreshing, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Outside a provider (the panel rendered on its own) a refresh is a plain `router.refresh()` and nothing locks. */
export function useTaskSync(): TaskSync {
  const router = useRouter();
  const ctx = useContext(Ctx);
  return ctx ?? { refreshing: false, refresh: () => router.refresh() };
}
