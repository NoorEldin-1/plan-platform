'use client';

import { useRef, type ReactNode } from 'react';

/**
 * Real sign-out is a CSRF-protected POST to /auth/logout (a link would be a CSRF/prefetch hazard).
 * Renders the hidden form and returns the function that submits it. Without a token (mock session in
 * dev) there is nothing to end server-side, so callers fall back to plain navigation.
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
    submit: () => ref.current?.requestSubmit(),
  };
}
