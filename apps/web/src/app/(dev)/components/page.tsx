import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { isDevToolsEnabled } from '../../../lib/dev-tools';
import { Gallery } from './gallery';

export async function generateMetadata(): Promise<Metadata> {
  if (!isDevToolsEnabled()) return {};
  const t = await getTranslations('gallery');
  return { title: t('title') };
}

/** Design-system gallery: dev/demo only. In production (without the opt-in flag) the route does not exist. */
export default function ComponentsPage() {
  if (!isDevToolsEnabled()) notFound();
  return <Gallery />;
}
