'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePermissions } from '../../lib/session-context';
import { TransitionLink } from '../../lib/view-transitions';

/**
 * The one sub-navigation of the Studio (reference `.subnav`), rendered by the Studio layout above every Studio page.
 * It lists all twelve Studio sections; each link is hidden without the permission its page asks for. A section is
 * current on its own route and on every route below it (a brand, a campaign, a post).
 */
export const STUDIO_SECTIONS = [
  { href: '/studio/dashboard', key: 'overview', permission: 'studio.read' },
  { href: '/studio/brands', key: 'brands', permission: 'studio.read' },
  { href: '/studio/campaigns', key: 'campaigns', permission: 'studio.read' },
  { href: '/studio/accounts', key: 'accounts', permission: 'studio.read' },
  { href: '/studio/ideas', key: 'ideas', permission: 'studio.read' },
  { href: '/studio/media', key: 'media', permission: 'studio.read' },
  { href: '/studio/content', key: 'content', permission: 'studio.read' },
  { href: '/studio/calendar', key: 'calendar', permission: 'social.read' },
  { href: '/studio/queue', key: 'queue', permission: 'social.read' },
  { href: '/studio/analytics', key: 'analytics', permission: 'social.read' },
  { href: '/studio/inbox', key: 'inbox', permission: 'social.read' },
  { href: '/studio/competitors', key: 'competitors', permission: 'social.read' },
] as const;

export function StudioNav() {
  const t = useTranslations('studioHub.nav');
  const pathname = usePathname();
  const { can } = usePermissions();
  const links = STUDIO_SECTIONS.filter((l) => can(l.permission));
  // The Studio itself is the content plan and the project library; the publishing pages keep their own navigation.
  if (links.length === 0 || pathname === '/studio' || /^\/studio\/plan(\/|$)/.test(pathname))
    return null;
  return (
    <nav aria-label={t('label')} className="subnav" data-testid="studio-nav">
      {links.map((l) => {
        const active = pathname === l.href || pathname.startsWith(`${l.href}/`);
        return (
          <TransitionLink
            key={l.href}
            href={l.href}
            className="chip"
            // twelve links on every Studio page: prefetching all of them would load twelve routes per page view
            prefetch={false}
            aria-current={active ? 'page' : undefined}
          >
            {t(l.key)}
          </TransitionLink>
        );
      })}
    </nav>
  );
}
