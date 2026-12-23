'use client';

import { useRef, type ReactNode } from 'react';

const hasPush = (): boolean => {
  try {
    return localStorage.getItem('plan.push') !== null;
  } catch {
    return false;
  }
};

/**
 * Real sign-out is a CSRF-protected POST to /auth/logout (a link would be a CSRF/prefetch hazard).
 * Renders the hidden form and returns the function that submits it. Without a token (mock session in
 * dev) there is nothing to end server-side, so callers fall back to plain navigation.
 * Notifications of this browser end with the session: the next person here must not see them.
 */
export function useSignOut(csrfToken: string | undefined): {
  form: ReactNode;
  submit: (() => void) | null;
} {
  const ref = useRef<HTMLFormElement>(null);
  if (!csrfToken) return { form: null, submit: null };
  return {
    form: (
      <form ref={ref} method="post" action="/auth/logout" hidden>
        <input type="hidden" name="csrf" value={csrfToken} />
      </form>
    ),
    submit: () => {
      const leave = () => ref.current?.requestSubmit();
      if (!hasPush()) return leave();
      const forgotten = import('../lib/push').then((push) => push.forgetPush());
      const late = new Promise((resolve) => setTimeout(resolve, 2000));
      void Promise.race([forgotten, late])
        .catch(() => undefined)
        .then(leave);
    },
  };
}
