import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BareFrame } from '../../../components/bare-frame';
import { tryReadAuthEnv } from '../../../lib/auth/env';
import { internalForwardHeaders } from '../../../lib/auth/forward.server';
import { callUnsubscribe, type UnsubscribeResult } from './_lib/api';
import { UnsubscribeView } from './unsubscribe-view';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('notifications.unsubscribe');
  return {
    title: t('title'),
    // The address carries the token of an e-mail: keep it out of search indexes and Referer headers.
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

/** Where the link of a notification e-mail lands. Opening it changes nothing; the button does. */
export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const raw = (await searchParams).token;
  const token = (Array.isArray(raw) ? raw[0] : raw) ?? '';
  const env = tryReadAuthEnv();
  let link: UnsubscribeResult = { kind: 'invalid' };
  if (token)
    link = env
      ? await callUnsubscribe(env.apiBaseUrl, 'GET', token, await internalForwardHeaders(env))
      : { kind: 'unavailable' };
  return (
    <BareFrame>
      <UnsubscribeView token={token} link={link} />
    </BareFrame>
  );
}
