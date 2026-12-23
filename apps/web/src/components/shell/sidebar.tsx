'use client';

import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Fragment } from 'react';
import { Avatar, Icon, cx } from '@plan/ui';
import { NAV_ITEMS, activeNavId, visibleNav, type NavGroup } from '../../lib/nav';
import { useFormat } from '../../lib/use-format';
import { usePrefs } from '../../lib/prefs-context';
import { usePermissions, useSession } from '../../lib/session-context';
import { TransitionLink } from '../../lib/view-transitions';

/** Own chunk, after the page: pages without chat pay nothing for it. */
const ChatBadge = dynamic(() => import('../chat/chat-badge'), { ssr: false });

/** Expandable sidebar with groups (reference `sidebar()`); becomes the bottom bar on mobile via CSS. */
export function Sidebar() {
  const t = useTranslations('nav');
  const pathname = usePathname();
  const { sidebar, toggleSidebar } = usePrefs();
  const { permissions } = usePermissions();
  const { organization, featureFlags, mock } = useSession();
  const f = useFormat();
  const expanded = sidebar === 'expanded';

  const items = visibleNav(NAV_ITEMS, permissions, undefined, featureFlags);
  const active = activeNavId(items, pathname);
  let last: NavGroup | undefined;

  return (
    <nav className={cx('sidebar', expanded && 'expanded')} aria-label={t('label')}>
      <div className="side-scroll">
        {items.map((n) => {
          const sep = n.group !== last && last !== undefined;
          const heading = n.group !== last && expanded;
          last = n.group;
          const label = t(`items.${n.labelKey}`);
          return (
            <Fragment key={n.id}>
              {sep ? <div className="side-sep" role="presentation" /> : null}
              {heading ? <div className="side-group">{t(`groups.${n.group}`)}</div> : null}
              <TransitionLink
                className="side-btn"
                href={n.href}
                aria-label={label}
                aria-current={active === n.id ? 'page' : undefined}
                aria-describedby={n.id === 'chat' ? 'nav-chat-unread' : undefined}
                data-nav={n.id}
              >
                <Icon name={n.icon} size={20} />
                <span className="side-label">{label}</span>
                {n.id === 'chat' && !mock ? <ChatBadge id="nav-chat-unread" /> : null}
                {expanded ? null : (
                  <span className="tip" aria-hidden="true">
                    {label}
                  </span>
                )}
              </TransitionLink>
            </Fragment>
          );
        })}
      </div>
      {expanded ? (
        <div className="side-foot">
          <div className="side-org">
            <Avatar
              decorative
              name={organization.name}
              initials={organization.initials}
              color={organization.color}
              size="sm"
            />
            <span>
              <b>{organization.name}</b>
              <br />
              <span className="muted">
                {f.num(organization.members)} {t('members')}
              </span>
            </span>
          </div>
        </div>
      ) : null}
      <button
        type="button"
        className="side-toggle"
        id="sidebar-toggle"
        aria-expanded={expanded}
        aria-label={expanded ? t('collapse') : t('expand')}
        title={`${t('toggle')} ([)`}
        onClick={toggleSidebar}
      >
        <Icon name={expanded ? 'chevLeft' : 'chevRight'} size={16} flip />
        {expanded ? <span className="side-label">{t('collapseShort')}</span> : null}
      </button>
    </nav>
  );
}
