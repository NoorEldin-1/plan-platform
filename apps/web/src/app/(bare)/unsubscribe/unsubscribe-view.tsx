'use client';

import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Button } from '@plan/ui';
import { unsubscribeAction } from './actions';
import type { UnsubscribeResult } from './_lib/api';

/** One question and one button; afterwards, or when the link is not valid, the way to the preferences. */
export function UnsubscribeView({ token, link }: { token: string; link: UnsubscribeResult }) {
  const t = useTranslations('notifications');
  const [state, setState] = useState<'ask' | 'done' | 'invalid' | 'failed'>(
    link.kind === 'ok' ? 'ask' : link.kind === 'invalid' ? 'invalid' : 'failed',
  );
  const [pending, start] = useTransition();
  const category = link.kind === 'ok' ? t(`prefLabel.${link.category}`) : '';

  const confirm = () =>
    start(async () => {
      const result = await unsubscribeAction(token).catch((): UnsubscribeResult => ({
        kind: 'unavailable',
      }));
      setState(result.kind === 'ok' ? 'done' : result.kind === 'invalid' ? 'invalid' : 'failed');
    });

  const title =
    state === 'done'
      ? t('unsubscribe.doneTitle')
      : state === 'invalid'
        ? t('unsubscribe.invalidTitle')
        : t('unsubscribe.title');
  const preferences = (
    <a className="btn" href="/notifications" data-testid="unsubscribe-preferences">
      {t('unsubscribe.preferences')}
    </a>
  );

  return (
    <section
      className="card"
      aria-labelledby="unsubscribe-title"
      aria-live="polite"
      data-testid="unsubscribe"
      data-state={state}
    >
      <h1 id="unsubscribe-title">{title}</h1>
      {state === 'done' && <p>{t('unsubscribe.done', { category })}</p>}
      {state === 'invalid' && <p>{t('unsubscribe.invalid')}</p>}
      {(state === 'ask' || state === 'failed') && category && (
        <p>{t('unsubscribe.text', { category })}</p>
      )}
      {state === 'failed' && <p role="alert">{t('unsubscribe.failed')}</p>}
      <div className="row wrap">
        {(state === 'ask' || (state === 'failed' && category)) && (
          <Button
            variant="primary"
            onClick={confirm}
            disabled={pending}
            data-testid="unsubscribe-confirm"
          >
            {t('unsubscribe.confirm')}
          </Button>
        )}
        {state !== 'ask' && preferences}
      </div>
    </section>
  );
}
