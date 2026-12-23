'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useLayoutEffect, useState } from 'react';
import { watchAddress } from '../../lib/chat/navigate';

const current = () =>
  `${window.location.pathname}?${new URLSearchParams(window.location.search).toString()}`;
const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * The address of the chat screen. The router follows a pressed conversation as a transition, which takes seconds on a
 * slow computer; meanwhile the previous one would stay open and receive what is typed. So the address is taken from the
 * browser at once, until the router has caught up.
 */
export function useAddress(): { path: string; params: URLSearchParams } {
  const routed = `${usePathname()}?${useSearchParams().toString()}`;
  const [ahead, setAhead] = useState<string | null>(null);
  useEffect(() => {
    // Back to another part of Plane: this screen only waits to be replaced.
    const follow = () => {
      if (/^\/chat(\/|$)/.test(window.location.pathname)) setAhead(current());
    };
    window.addEventListener('popstate', follow);
    const stop = watchAddress(follow);
    return () => {
      stop();
      window.removeEventListener('popstate', follow);
    };
  }, []);
  useBrowserLayoutEffect(() => {
    if (routed === current()) setAhead(null);
  }, [routed, ahead]);
  const [path = '', query = ''] = (ahead ?? routed).split('?');
  return { path, params: new URLSearchParams(query) };
}
