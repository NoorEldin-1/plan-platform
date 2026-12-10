import { notFound } from 'next/navigation';
import { isKnownPlaceholder, permissionForPath } from '../../../lib/nav';
import { ComingSoon } from './coming-soon';

/**
 * Routes from the spec's app map that later tasks implement. They already live inside the shell, respect the
 * nav permission, and show a "coming soon" state; anything else is a real 404.
 */
export default async function PlaceholderPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const path = '/' + slug.map((s) => decodeURIComponent(s)).join('/');
  if (!isKnownPlaceholder(path)) notFound();
  return <ComingSoon path={path} permission={permissionForPath(path)} />;
}
