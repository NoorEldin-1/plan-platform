'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

const ITEMS = [
  { id: 'ideas', href: '/studio/ideas' },
  { id: 'media', href: '/studio/media' },
  { id: 'content', href: '/studio/content' },
] as const;

/** Links between the content screens of the Studio (ideas, media, posts). */
export function StudioContentTabs() {
  const t = useTranslations('studioContent.tabs');
  const pathname = usePathname();
  return (
    <nav className="row wrap mb" aria-label={t('label')}>
      {ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.id}
            href={item.href}
            className={active ? 'btn btn-dark btn-sm' : 'btn btn-sm'}
            aria-current={active ? 'page' : undefined}
          >
            {t(item.id)}
          </Link>
        );
      })}
    </nav>
  );
}
