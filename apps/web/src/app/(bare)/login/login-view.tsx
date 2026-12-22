'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Field, Icon, Input, Progress, Segmented } from '@plan/ui';
import { PrefButtons } from '../../../components/bare-frame';
import { isDevToolsEnabled } from '../../../lib/dev-tools';

type LoginState = 'default' | 'redirecting' | 'invalid' | 'suspended' | 'unavailable' | 'failed';

/** `?error=` values written by the /auth routes (see lib/auth/handlers.ts). */
export type LoginErrorParam = 'expired' | 'state' | 'denied' | 'failed' | 'unavailable';

const STATE_FOR_ERROR: Record<LoginErrorParam, LoginState> = {
  expired: 'invalid',
  state: 'invalid',
  denied: 'failed',
  failed: 'failed',
  unavailable: 'unavailable',
};

/** The hand-over to Keycloak is cancellable for a moment so a mis-click does not strand the user. */
const REDIRECT_DELAY_MS = 900;

/** Opens a blank message to whoever administers access (the identity theme's "Contact an owner" does the same). */
const CONTACT_HREF = 'mailto:?subject=Plane%20account%20access';

/**
 * Login (reference `/login`). Single sign-on is Keycloak: both the SSO button and the e-mail form hand over to
 * `/auth/login` (authorization code + PKCE); the e-mail only pre-fills the Keycloak form (`login_hint`), whose themed
 * password screen (infrastructure/keycloak/themes/plan) is the second and last step. "Forgot password" and "Create an
 * account" open Keycloak's own reset and registration forms through `/auth/login?step=reset|register`.
 */
export function LoginView({
  error,
  registrationEnabled = false,
}: {
  error?: LoginErrorParam;
  /** Show "Create an account" (only while the realm and `AUTH_REGISTRATION_ENABLED` allow it). */
  registrationEnabled?: boolean;
}) {
  const t = useTranslations('login');
  const [state, setState] = useState<LoginState>(error ? STATE_FOR_ERROR[error] : 'default');
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState(false);
  const [target, setTarget] = useState('/auth/login');

  useEffect(() => {
    if (state !== 'redirecting') return;
    const timer = setTimeout(() => window.location.assign(target), REDIRECT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state, target]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    setEmailError(!ok);
    if (!ok) return;
    setTarget(`/auth/login?login_hint=${encodeURIComponent(value)}`);
    setState('redirecting');
  };

  const taglines = [t('tag1'), t('tag2'), t('tag3'), t('tag4')];

  return (
    <div className="hm-pg hm-login">
      <aside className="hm-login-art">
        <div className="brandmark">
          <span className="logo">
            <Icon name="layers" size={17} />
          </span>
          <span>Plane</span>
        </div>
        <div className="hm-tagline">
          <p
            style={{
              fontSize: 'clamp(34px,4.4vw,58px)',
              lineHeight: 1.05,
              letterSpacing: '-.035em',
              margin: '0 0 18px',
              fontWeight: 600,
            }}
          >
            {taglines.map((x, i) => (
              <span
                key={x}
                style={{ display: 'block', opacity: i === taglines.length - 1 ? 0.55 : 1 }}
              >
                {x}
              </span>
            ))}
          </p>
          <p>{t('pitch')}</p>
        </div>
        <div className="hm-art-cards">
          <div className="hm-art-card">
            <div className="row between">
              <b>{t('artProject')}</b>
              <Badge tone="green">{t('onTrack')}</Badge>
            </div>
            <Progress value={0.68} label={t('artProject')} style={{ marginTop: 12 }} />
            <div className="row between muted" style={{ marginTop: 8, fontSize: 12 }}>
              <span>68%</span>
              <span>{t('artDue')}</span>
            </div>
          </div>
          <div className="hm-art-card sm">
            <div className="row">
              <Icon name="approve" size={18} />
              <div>
                <b>{t('artApprovals')}</b>
                <div className="muted" style={{ fontSize: 12 }}>
                  {t('artApprovalItem')}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="hm-art-foot">{t('foot')}</div>
      </aside>

      <main className="hm-login-main" id="main" tabIndex={-1}>
        <div className="hm-login-tools">
          <PrefButtons />
        </div>
        <div className="hm-login-card" aria-live="polite">
          {state === 'redirecting' ? (
            <div className="hm-center" role="status">
              <span className="hm-spinner" aria-hidden="true" />
              <h1 className="h2">{t('redirecting')}</h1>
              <p className="muted">{t('redirectingText')}</p>
              <Button size="sm" onClick={() => setState('default')}>
                {t('cancel')}
              </Button>
            </div>
          ) : (
            <>
              {state === 'invalid' ? (
                <div className="banner danger" role="alert">
                  <Icon name="alert" size={18} />
                  <div>
                    <b>{t('invalidTitle')}</b>
                    <div style={{ marginTop: 2 }}>{t('invalidText')}</div>
                  </div>
                </div>
              ) : null}
              {state === 'unavailable' || state === 'failed' ? (
                <div className="banner danger" role="alert">
                  <Icon name="alert" size={18} />
                  <div>
                    <b>{t(state === 'unavailable' ? 'unavailableTitle' : 'failedTitle')}</b>
                    <div style={{ marginTop: 2 }}>
                      {t(state === 'unavailable' ? 'unavailableText' : 'failedText')}
                    </div>
                  </div>
                </div>
              ) : null}
              {state === 'suspended' ? (
                <div className="banner danger" role="alert">
                  <Icon name="ban" size={18} />
                  <div>
                    <b>{t('suspendedTitle')}</b>
                    <div style={{ marginTop: 2 }}>{t('suspendedText')}</div>
                    <div className="row wrap" style={{ marginTop: 8 }}>
                      <a className="btn btn-sm" href={CONTACT_HREF}>
                        <Icon name="mail" size={14} />
                        {t('contactOwner')}
                      </a>
                    </div>
                  </div>
                </div>
              ) : null}
              <div className="hm-ico" style={{ marginTop: state !== 'default' ? 16 : 0 }}>
                <Icon name="key" size={24} />
              </div>
              <h1 className="hm-h">{t('heading')}</h1>
              <p className="muted" style={{ margin: '6px 0 20px' }}>
                {t('sub')}
              </p>
              <Button
                variant="dark"
                size="lg"
                icon="shield"
                className="hm-block"
                onClick={() => {
                  setTarget('/auth/login');
                  setState('redirecting');
                }}
                id="sso"
              >
                {t('sso')}
              </Button>
              <div className="hm-or">
                <span>{t('or')}</span>
              </div>
              <form onSubmit={submit} noValidate>
                <Field
                  label={t('email')}
                  hint={t('emailHint')}
                  error={emailError ? t('emailError') : undefined}
                >
                  <Input
                    type="email"
                    autoComplete="username"
                    inputMode="email"
                    placeholder="name@company.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (emailError) setEmailError(false);
                    }}
                  />
                </Field>
                <Button type="submit" className="hm-block" style={{ marginTop: 14 }}>
                  {t('continueEmail')}
                  <Icon name="arrowRight" size={16} flip />
                </Button>
              </form>
              <div className="row between wrap" style={{ marginTop: 14, fontSize: 'var(--fs-sm)' }}>
                <a href="/auth/login?step=reset" style={{ textDecoration: 'underline' }}>
                  {t('forgot')}
                </a>
                {registrationEnabled ? (
                  <span>
                    {t('newTo')}{' '}
                    <a
                      href="/auth/login?step=register"
                      style={{ fontWeight: 600, textDecoration: 'underline' }}
                    >
                      {t('createAccount')}
                    </a>
                  </span>
                ) : null}
              </div>
              <p className="hint" style={{ margin: '18px 0 0', textAlign: 'center' }}>
                {t('trouble')}{' '}
                <a href={CONTACT_HREF} style={{ textDecoration: 'underline' }}>
                  {t('troubleLink')}
                </a>
              </p>
              <p className="hint" style={{ margin: '8px 0 0', textAlign: 'center' }}>
                <a href="/guide" style={{ textDecoration: 'underline', fontWeight: 600 }}>
                  {t('guide')}
                </a>
              </p>
            </>
          )}
        </div>
        {isDevToolsEnabled() ? (
          <div className="hm-demo">
            <span className="muted" aria-hidden="true">
              {t('previewState')}
            </span>
            <Segmented
              aria-label={t('previewState')}
              value={state}
              onChange={(v) => {
                setEmailError(false);
                setState(v as LoginState);
              }}
              items={[
                { value: 'default', label: t('stateDefault') },
                { value: 'redirecting', label: t('stateRedirecting') },
                { value: 'invalid', label: t('stateInvalid') },
                { value: 'suspended', label: t('stateSuspended') },
              ]}
            />
          </div>
        ) : null}
      </main>
    </div>
  );
}
