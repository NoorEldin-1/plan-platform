'use client';

import { useFormat } from '../lib/use-format';

/**
 * How long ago something happened. The server and the reader's clock never agree to the second, so the text may differ
 * when React takes the page over: that is expected and must not make it render the page again. A clock that is behind
 * never puts what already happened in the future.
 */
export function RelTime({ at }: { at: string }) {
  const f = useFormat();
  const now = Math.max(Date.now(), new Date(at).getTime());
  return <span suppressHydrationWarning>{f.rel(at, now)}</span>;
}
