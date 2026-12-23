'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, useToast } from '@plan/ui';
import type { PushOwner } from '../../lib/push';
import { usePush } from '../notifications/use-push';

const ASKED = 'plan.push.asked';

/** Offers the notifications of the browser once, until answered. The setting stays in the notification preferences. */
export function PushPrompt({ owner }: { owner: PushOwner }) {
  const t = useTranslations('chat.push');
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const { state, busy, toggle } = usePush(owner, ask);
  useEffect(() => {
    try {
      setAsk(
        'Notification' in window &&
          Notification.permission === 'default' &&
          !localStorage.getItem(ASKED),
      );
    } catch {
      // no storage: it would ask on every visit
    }
  }, []);
  if (!ask || state !== 'off') return null;
  const done = () => {
    localStorage.setItem(ASKED, '1');
    setAsk(false);
  };
  const turnOn = async () => {
    const result = await toggle(true);
    if (result === 'failed') return void toast(t('failed'), { tone: 'red', icon: 'alert' });
    if (result === 'on') toast(t('on'), { tone: 'green' });
    done();
  };
  return (
    <div className="ch-push" role="group" aria-label={t('label')} data-testid="push-prompt">
      <p>{t('text')}</p>
      <div>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void turnOn()}>
          {t('turnOn')}
        </Button>
        <Button size="sm" variant="ghost" onClick={done}>
          {t('notNow')}
        </Button>
      </div>
    </div>
  );
}
