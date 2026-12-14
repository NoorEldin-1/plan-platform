'use client';

import Link, { type LinkProps } from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';

export type TransitionType = 'page' | 'theme' | 'fade' | 'layout';

interface Api {
  /** Runs `action` inside a View Transition when supported and motion is allowed; otherwise just runs it. */
  run: (
    type: TransitionType,
    action: () => void,
    opts?: { sync?: boolean; origin?: HTMLElement | null },
  ) => void;
  push: (href: string) => void;
}

const Ctx = createContext<Api | null>(null);

const reduced = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const supported = () => typeof document.startViewTransition === 'function' && !reduced();

/**
 * Reference motion system: only `.main` morphs on navigation (page), the theme reveals as a circle from the
 * toggle, language swaps fade, sidebar resize uses the layout transition. All of it is skipped for
 * `prefers-reduced-motion`.
 */
export function ViewTransitionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const locale = useLocale();
  const settle = useRef<(() => void) | null>(null);

  // Async updates (navigation, locale refresh) are finished once the new route/locale committed.
  useEffect(() => {
    settle.current?.();
    settle.current = null;
  }, [pathname, locale]);

  const run = useCallback<Api['run']>((type, action, opts = {}) => {
    if (!supported()) return action();
    const root = document.documentElement;
    if (opts.origin) {
      const r = opts.origin.getBoundingClientRect();
      root.style.setProperty('--vt-x', `${r.left + r.width / 2}px`);
      root.style.setProperty('--vt-y', `${r.top + r.height / 2}px`);
    }
    root.dataset.vt = type;
    const vt = document.startViewTransition(
      () =>
        new Promise<void>((resolve) => {
          if (opts.sync) {
            flushSync(action);
            resolve();
            return;
          }
          settle.current = resolve;
          action();
          setTimeout(resolve, 1500); // never hang the page on a slow response
        }),
    );
    void vt.finished.finally(() => delete root.dataset.vt);
  }, []);

  const push = useCallback(
    (href: string) => {
      // The link's click handler called preventDefault (this IS the navigation): tell the progress bar.
      window.dispatchEvent(new CustomEvent('plan:navigation-start', { detail: { href } }));
      run('page', () => router.push(href));
    },
    [run, router],
  );
  const value = useMemo(() => ({ run, push }), [run, push]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useViewTransition(): Api {
  const v = useContext(Ctx);
  if (!v) throw new Error('useViewTransition must be used inside <ViewTransitionProvider>');
  return v;
}

/** next/link that animates the page change with a View Transition (falls back to a plain navigation). */
export function TransitionLink({
  href,
  onClick,
  children,
  ...rest
}: LinkProps & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { push } = useViewTransition();
  const pathname = usePathname();
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented) return;
    const target =
      typeof href === 'string' ? href : ((href as { pathname?: string | null }).pathname ?? '');
    const plain =
      e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !rest.target;
    if (!plain || !target.startsWith('/') || target === pathname) return;
    if (!supported()) return;
    e.preventDefault();
    push(target);
  };
  return (
    <Link href={href} onClick={handle} {...rest}>
      {children}
    </Link>
  );
}
