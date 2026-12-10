'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, Field, Icon, Input, Progress, Segmented } from '@plan/ui';
import { PrefButtons } from '../../../components/bare-frame';
import { isDevToolsEnabled } from '../../../lib/dev-tools';
import { useViewTransition } from '../../../lib/view-transitions';

type LoginState = 'default' | 'redirecting' | 'invalid' | 'suspended';

/**
 * Login placeholder (reference `/login`): UI only. Real OIDC redirect arrives with task 1.7; the SSO button
 * currently simulates the redirect and continues to the organization picker.
 */
export function LoginView() {
  const t = useTranslations('login');
  const { push } = useViewTransition();
  const [state, setState] = useState<LoginState>('default');
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState(false);

  useEffect(() => {
    if (state !== 'redirecting') return;
    const timer = setTimeout(() => push('/select-organization'), 1400);
    return () => clearTimeout(timer);
  }, [state, push]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
    setEmailError(!ok);
    if (ok) setState('redirecting');
  };

  const taglines = [t('tag1'), t('tag2'), t('tag3'), t('tag4')];

  return (
    <div className="hm-pg hm-login">
      <aside className="hm-login-art">
        <div className="brandmark">
          <span className="logo">
            <Icon name="layers" size={17} />
          </span>
          <span>PLAN</span>
        </div>
        <div className="hm-tagline">
          <p style={{ fontSize: 'clamp(34px,4.4vw,58px)', lineHeight: 1.05, letterSpacing: '-.035em', margin: '0 0 18px', fontWeight: 600 }}>
            {taglines.map((x, i) => (
              <span key={x} style={{ display: 'block', opacity: i === taglines.length - 1 ? 0.55 : 1 }}>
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
              {state === 'suspended' ? (
                <div className="banner danger" role="alert">
                  <Icon name="ban" size={18} />
                  <div>
                    <b>{t('suspendedTitle')}</b>
                    <div style={{ marginTop: 2 }}>{t('suspendedText')}</div>
                  </div>
                </div>
              ) : null}
              <div className="hm-ico" style={{ marginTop: state === 'invalid' || state === 'suspended' ? 16 : 0 }}>
                <Icon name="key" size={24} />
              </div>
              <h1 className="hm-h">{t('heading')}</h1>
              <p className="muted" style={{ margin: '6px 0 20px' }}>
                {t('sub')}
              </p>
              <Button variant="dark" size="lg" icon="shield" className="hm-block" onClick={() => setState('redirecting')} id="sso">
                {t('sso')}
              </Button>
              <div className="hm-or">
                <span>{t('or')}</span>
              </div>
              <form onSubmit={submit} noValidate>
                <Field label={t('email')} hint={t('emailHint')} error={emailError ? t('emailError') : undefined}>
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
                <a href="/forgot-password" style={{ textDecoration: 'underline' }}>
                  {t('forgot')}
                </a>
                <span>
                  {t('newTo')}{' '}
                  <a href="/signup" style={{ fontWeight: 600, textDecoration: 'underline' }}>
                    {t('createAccount')}
                  </a>
                </span>
              </div>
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
