'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import { Avatar, Button, Icon, Menu, useConfirm, useToast, type MenuEntry } from '@plan/ui';
import { isDevToolsEnabled } from '../../lib/dev-tools';
import { COOKIES, writeCookie } from '../../lib/prefs';
import { usePrefs } from '../../lib/prefs-context';
import { NotificationBell } from '../notifications/bell';
import { useSignOut } from '../sign-out';
import { useSession } from '../../lib/session-context';
import { TransitionLink, useViewTransition } from '../../lib/view-transitions';

export function Topbar() {
  const t = useTranslations('shell');
  const tn = useTranslations('nav');
  const session = useSession();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { push } = useViewTransition();
  const { theme, toggleTheme, toggleLocale, locale } = usePrefs();
  const themeBtn = useRef<HTMLButtonElement>(null);
  const devTools = isDevToolsEnabled();
  const signOut = useSignOut(session.csrfToken);

  const switchOrg = (id: string) => {
    if (id === session.organization.id) return;
    writeCookie(COOKIES.org, id);
    router.refresh();
    toast(t('switchedOrg'));
  };
  const orgItems: MenuEntry[] = [
    ...session.organizations
      .filter((o) => o.status === 'active')
      .map<MenuEntry>((o) => ({
        id: o.id,
        label: o.name,
        checked: o.id === session.organization.id,
        leading: (
          <Avatar decorative name={o.name} initials={o.initials} color={o.color} size="sm" />
        ),
        onSelect: () => switchOrg(o.id),
      })),
    { type: 'separator', id: 'sep' },
    {
      id: 'all',
      label: t('allOrgs'),
      icon: 'building',
      onSelect: () => push('/select-organization'),
    },
  ];

  const roleItems: MenuEntry[] = [
    { type: 'label', id: 'lbl', label: t('previewAs') },
    ...session.roles.map<MenuEntry>((r) => ({
      id: r.id,
      label: r.label,
      checked: r.id === session.role,
      onSelect: () => {
        writeCookie(COOKIES.role, r.id);
        router.refresh();
      },
    })),
  ];

  const userItems: MenuEntry[] = [
    {
      id: 'tasks',
      label: tn('items.mywork'),
      icon: 'checkSquare',
      onSelect: () => push('/me/tasks'),
    },
    {
      id: 'timesheet',
      label: t('myTimesheet'),
      icon: 'clock',
      onSelect: () => push('/me/timesheets'),
    },
    ...(devTools
      ? [
          {
            id: 'ds',
            label: tn('items.components'),
            icon: 'grid' as const,
            onSelect: () => push('/components'),
          },
        ]
      : []),
    { type: 'separator', id: 's2' },
    {
      id: 'signout',
      label: t('signOut'),
      icon: 'logout',
      danger: true,
      onSelect: async () => {
        const ok = await confirm({
          title: t('signOutTitle'),
          text: t('signOutText'),
          confirmLabel: t('signOut'),
          danger: true,
        });
        if (!ok) return;
        if (signOut.submit) signOut.submit();
        else push('/login');
      },
    },
  ];

  return (
    <header className="topbar">
      {signOut.form}
      <TransitionLink className="brandmark" href="/dashboard" aria-label="PLAN">
        <span className="logo">
          <Icon name="layers" size={17} />
        </span>
        <span>PLAN</span>
      </TransitionLink>

      <Menu
        label={t('switchOrg')}
        trigger={
          <Button size="sm" id="org-switch" title={t('switchOrg')}>
            <Avatar
              decorative
              name={session.organization.name}
              initials={session.organization.initials}
              color={session.organization.color}
              size="sm"
            />
            <span className="tb-collapse">{session.organization.name}</span>
            <Icon name="chevDown" size={14} />
          </Button>
        }
        items={orgItems}
      />

      <div className="spacer" />

      {session.mock && devTools ? (
        <Menu
          label={t('rolePreview')}
          trigger={
            <Button size="sm" id="role-switch" title={t('rolePreview')}>
              <Icon name="eye" size={14} />
              <span className="tb-collapse">{session.roleLabel}</span>
            </Button>
          }
          items={roleItems}
        />
      ) : null}
      <Button
        variant="ghost"
        iconOnly
        id="lang-toggle"
        aria-label={locale === 'ar' ? 'English' : 'العربية'}
        title={locale === 'ar' ? 'English' : 'العربية'}
        onClick={toggleLocale}
      >
        <Icon name="globe" />
      </Button>
      <Button
        ref={themeBtn}
        variant="ghost"
        iconOnly
        id="theme-toggle"
        aria-label={t('toggleTheme')}
        title={t('toggleTheme')}
        onClick={() => toggleTheme(themeBtn.current)}
      >
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </Button>
      <NotificationBell />
      <Menu
        label={t('accountMenu')}
        trigger={
          <button
            type="button"
            id="me-menu"
            className="row btn btn-ghost"
            style={{ height: 44, padding: '0 6px' }}
          >
            <Avatar
              decorative
              name={session.user.name}
              initials={session.user.initials}
              color={session.user.color}
            />
            <span className="tb-collapse-sr" style={{ textAlign: 'start', lineHeight: 1.15 }}>
              <b style={{ fontSize: 13 }}>{session.user.name}</b> <br />
              <span className="muted" style={{ fontSize: 11 }}>
                {session.user.title}
              </span>
            </span>
          </button>
        }
        items={userItems}
      />
    </header>
  );
}
