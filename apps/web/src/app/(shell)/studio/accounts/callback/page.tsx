import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OauthCallback } from '../../../../../components/studio/oauth-callback';
import { PageHead } from '../../../../../components/organization/page-state';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioHub.callback');
  // the address carries the single-use code: never leak it in a Referer header
  return { title: t('title'), referrer: 'no-referrer' };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string | undefined =>
  (Array.isArray(v) ? v[0] : v) || undefined;

/** Where the provider sends the browser back to: the page posts `state` and `code` to the API. */
export default async function OauthCallbackPage({ searchParams }: { searchParams: Search }) {
  const [t, sp] = await Promise.all([getTranslations('studioHub.callback'), searchParams]);
  return (
    <>
      <PageHead title={t('title')} sub={t('sub')} />
      <OauthCallback state={one(sp.state)} code={one(sp.code)} error={one(sp.error)} />
    </>
  );
}
