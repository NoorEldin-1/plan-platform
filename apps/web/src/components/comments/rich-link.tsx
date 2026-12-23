'use client';

import Link from 'next/link';
import { useSyncExternalStore, type ReactNode } from 'react';
import { Icon } from '@plan/ui';
import { otherSite, shortAddress } from '../../lib/link-text';

const never = () => () => undefined;

/**
 * A link in a message or a comment. An address written out is shown short; a page of Plane opens here, anything else
 * in a new tab; and words that name one site while the link goes to another are followed by the real one.
 */
export function RichLink({
  href,
  words,
  children,
}: {
  /** Already checked with `safeHref`. */
  href: string;
  /** The words of the link; not set when the address itself was written. */
  words?: string;
  children?: ReactNode;
}) {
  // The server does not know its public address, so there every link is an outside one until the page is taken over.
  const here = useSyncExternalStore(
    never,
    () => window.location.origin,
    () => null,
  );
  const url = URL.canParse(href) ? new URL(href) : null;
  const path = here && url?.origin === here ? url.pathname + url.search + url.hash : null;
  const mail = href.startsWith('mailto:');
  const written = words === undefined || words === href;
  const real = written ? null : otherSite(words, href);
  const inner = (
    <>
      <Icon name={mail ? 'mail' : path ? 'layers' : 'link'} size={13} aria-hidden="true" />
      {written ? <bdi dir="ltr">{shortAddress(href)}</bdi> : children}
    </>
  );
  // Files and sign-in are not pages of the app.
  const page = path && !/^\/(rt|api|auth)\//.test(path);
  return (
    <>
      {page ? (
        <Link className="cm-link" href={path} title={href} prefetch={false}>
          {inner}
        </Link>
      ) : (
        <a
          className="cm-link"
          href={href}
          title={href}
          {...(mail ? {} : { target: '_blank', rel: 'noopener noreferrer nofollow' })}
        >
          {inner}
        </a>
      )}
      {real ? <span className="cm-link-real"> ({real})</span> : null}
    </>
  );
}
