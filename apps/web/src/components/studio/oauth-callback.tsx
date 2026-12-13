'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { oauthCallbackAction } from '../../app/(shell)/studio/actions';

type Phase = { kind: 'working' } | { kind: 'done'; name: string } | { kind: 'error'; code: string };

/** Completes the OAuth handshake exactly once (a reload of the page would only be refused: the state is single-use). */
export function OauthCallback({
  state,
  code,
  error,
}: {
  state: string | undefined;
  code: string | undefined;
  error: string | undefined;
}) {
  const t = useTranslations('studioHub.callback');
  const te = useTranslations('studioHub.errors');
  const started = useRef(false);
  const [phase, setPhase] = useState<Phase>(
    state && (code || error) ? { kind: 'working' } : { kind: 'error', code: 'INVALID_CALLBACK' },
  );

  useEffect(() => {
    if (started.current || !state || !(code || error)) return;
    started.current = true;
    // the single-use values must not stay in the address bar or the history
    window.history.replaceState(null, '', window.location.pathname);
    void oauthCallbackAction({
      state,
      ...(code ? { code } : {}),
      ...(error ? { error } : {}),
    }).then((r) =>
      setPhase(
        r.ok ? { kind: 'done', name: r.data.displayName } : { kind: 'error', code: r.error.code },
      ),
    );
  }, [state, code, error]);

  return (
    <div data-testid="oauth-callback">
      {phase.kind === 'working' ? (
        <div role="status" className="row">
          <span>{t('working')}</span>
          <code className="muted" dir="ltr">
            /studio/accounts/callback?code=••••&amp;state=••••
          </code>
        </div>
      ) : phase.kind === 'done' ? (
        <div className="banner success" role="status">
          {t('connected', { name: phase.name })}
        </div>
      ) : (
        <div className="banner danger" role="alert">
          {te.has(phase.code) ? te(phase.code) : te('generic')}
        </div>
      )}
      {phase.kind !== 'working' ? (
        <p>
          <Link href="/studio/accounts">{t('back')}</Link>
        </p>
      ) : null}
    </div>
  );
}
