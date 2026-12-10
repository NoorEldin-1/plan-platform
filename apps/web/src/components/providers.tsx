'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { ConfirmProvider, ToastProvider } from '@plan/ui';
import type { Session } from '../lib/session-model';
import type { SidebarState, Theme } from '../lib/prefs';
import { PrefsProvider } from '../lib/prefs-context';
import { SessionProvider } from '../lib/session-context';
import { ViewTransitionProvider } from '../lib/view-transitions';

export function Providers({
  session,
  theme,
  sidebar,
  children,
}: {
  session: Session | null;
  theme: Theme;
  sidebar: SidebarState;
  children: ReactNode;
}) {
  const t = useTranslations('common');
  return (
    <ViewTransitionProvider>
      <PrefsProvider initialTheme={theme} initialSidebar={sidebar}>
        <SessionProvider session={session}>
          <ToastProvider>
            <ConfirmProvider
              labels={{
                confirm: t('confirm'),
                cancel: t('cancel'),
                close: t('close'),
                typePrompt: (w) => t('typeToConfirm', { word: w }),
              }}
            >
              {children}
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </PrefsProvider>
    </ViewTransitionProvider>
  );
}
