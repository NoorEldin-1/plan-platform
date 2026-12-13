import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

/** Keyset paging: a link to the next page (when the API gave a cursor) and one back to the first page. */
export async function Pager({
  cursor,
  nextCursor,
  hrefFor,
}: {
  cursor: string | undefined;
  nextCursor: string | null;
  hrefFor: (cursor: string | null) => string;
}) {
  if (!cursor && !nextCursor) return null;
  const t = await getTranslations('studioHub.pager');
  return (
    <nav
      aria-label={t('label')}
      className="row wrap"
      style={{ justifyContent: 'center', marginTop: 16 }}
    >
      {cursor ? (
        <Link className="btn btn-sm" href={hrefFor(null)}>
          {t('first')}
        </Link>
      ) : null}
      {nextCursor ? (
        <Link className="btn btn-sm" href={hrefFor(nextCursor)} rel="next">
          {t('next')}
        </Link>
      ) : null}
    </nav>
  );
}
