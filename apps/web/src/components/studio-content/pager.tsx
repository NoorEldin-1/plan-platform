'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@plan/ui';
import { useFormat } from '../../lib/use-format';
import { pageCount } from './content-logic';

/** Previous / next with "Page x of y" for a server-paged list. */
export function Pager({
  page,
  total,
  size,
  onPage,
}: {
  page: number;
  total: number;
  size: number;
  onPage: (page: number) => void;
}) {
  const t = useTranslations('studioContent.list');
  const tc = useTranslations('studioContent.common');
  const f = useFormat();
  const pages = pageCount(total, size);
  if (total <= size) return null;
  return (
    <nav className="row mt" aria-label={t('pagination')} style={{ justifyContent: 'center' }}>
      <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        {tc('previous')}
      </Button>
      <span className="muted" aria-live="polite" data-testid="pager-status">
        {t('pageOf', { page: f.num(page), pages: f.num(pages) })}
      </span>
      <Button size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {tc('next')}
      </Button>
    </nav>
  );
}
