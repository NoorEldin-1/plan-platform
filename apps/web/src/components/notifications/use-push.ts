'use client';

import { useCallback, useEffect, useState } from 'react';
import type { PushOwner, PushState } from '../../lib/push';

const load = () => import('../../lib/push');

/** The state of this browser; null while it is not known. */
export function usePush({ userId, organizationId }: PushOwner, enabled = true) {
  const [state, setState] = useState<PushState | null>(null);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void load()
      .then((push) => push.pushState({ userId, organizationId }))
      .then((s) => {
        if (!alive) return;
        setState(s.state);
        setPublicKey(s.publicKey);
      })
      .catch(() => undefined);
    return () => void (alive = false);
  }, [enabled, userId, organizationId]);

  const toggle = useCallback(
    async (on: boolean): Promise<PushState | 'failed'> => {
      setBusy(true);
      try {
        const push = await load();
        const owner = { userId, organizationId };
        const next =
          on && publicKey ? await push.turnPushOn(owner, publicKey) : await push.turnPushOff(owner);
        setState(next);
        return next;
      } catch {
        return 'failed';
      } finally {
        setBusy(false);
      }
    },
    [userId, organizationId, publicKey],
  );
  return { state, busy, toggle };
}
