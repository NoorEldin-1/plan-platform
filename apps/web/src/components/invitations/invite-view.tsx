'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Avatar, Badge, Button, Icon, useToast, type IconName } from '@plan/ui';
import { acceptInviteAction } from '../../app/(bare)/invites/actions';
import type { InvitePreview } from '../../app/(bare)/invites/_lib/api';
import { screenForAcceptError, type InviteScreen } from '../../app/(bare)/invites/_lib/state';
import { COOKIES, writeCookie } from '../../lib/prefs';
import { useFormat } from '../../lib/use-format';
import { BareFrame } from '../bare-frame';
import { useSignOut } from '../sign-out';

export interface InviteViewProps {
  token: string;
  initialScreen: InviteScreen;
  preview: InvitePreview | null;
  /** The signed-in person, when known. */
  viewer: { email: string; csrfToken: string } | null;
  /** A usable session exists (even if /me could not be read). */
  signedIn: boolean;
  /** Offer sign-up for an invitee who has no account yet (only while registration is switched on). */
  registrationEnabled?: boolean;
}

type Tone = '' | 'warn' | 'ok';

const HEAD: Partial<
  Record<InviteScreen, { icon: IconName; tone: Tone; title: string; text: string }>
> = {
  expired: { icon: 'clock', tone: 'warn', title: 'expiredTitle', text: 'expiredText' },
  revoked: { icon: 'ban', tone: 'warn', title: 'revokedTitle', text: 'revokedText' },
  used: { icon: 'check', tone: 'ok', title: 'usedTitle', text: 'usedText' },
  notfound: { icon: 'link', tone: 'warn', title: 'notFoundTitle', text: 'notFoundText' },
  unavailable: { icon: 'alert', tone: 'warn', title: 'unavailableTitle', text: 'unavailableText' },
  unverified: { icon: 'mail', tone: 'warn', title: 'unverifiedTitle', text: 'unverifiedText' },
};

/**
 * `/invites/:token` (reference "Accept invitation"): preview, sign in to accept, accept, and the dead-end states
 * (expired, revoked, already used, wrong account, already a member). The token only ever travels to the server
 * (preview and accept); nothing here stores it.
 */
export function InviteView({
  token,
  initialScreen,
  preview,
  viewer,
  signedIn,
  registrationEnabled = false,
}: InviteViewProps) {
  const t = useTranslations('invites');
  const f = useFormat();
  const toast = useToast();
  const router = useRouter();
  const signOut = useSignOut(viewer?.csrfToken);
  const [screen, setScreen] = useState<InviteScreen>(initialScreen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joinedOrg, setJoinedOrg] = useState<string | null>(null);

  const signInHref = `/auth/login?returnTo=${encodeURIComponent(`/invites/${token}`)}`;
  // New invitee: Keycloak's sign-up form with the invited address filled in, then back to this invitation.
  const registerHref = `/auth/login?step=register&returnTo=${encodeURIComponent(`/invites/${token}`)}${
    preview?.email ? `&login_hint=${encodeURIComponent(preview.email)}` : ''
  }`;

  async function accept() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await acceptInviteAction(token);
    if (result.ok) {
      writeCookie(COOKIES.org, result.data.organizationId);
      setJoinedOrg(result.data.organizationName);
      setScreen('joined');
      toast(t('joinedToast', { org: result.data.organizationName }), {
        tone: 'green',
        icon: 'check',
      });
      router.push('/dashboard');
      router.refresh();
      return;
    }
    setBusy(false);
    if (result.error.status === 401) {
      window.location.assign(signInHref);
      return;
    }
    const next = screenForAcceptError(result.error.code);
    if (next) setScreen(next);
    else setError(result.error.status === 429 ? t('errorRateLimited') : t('errorGeneric'));
  }

  const roleLabel = preview
    ? t.has(`roles.${preview.role.key}`)
      ? t(`roles.${preview.role.key}`)
      : preview.role.name
    : '';
  const scopeLabel = preview
    ? preview.scope.type === 'department' && preview.scope.name
      ? t('scopeDepartment', { name: preview.scope.name })
      : preview.scope.type === 'workspace' && preview.scope.name
        ? t('scopeWorkspace', { name: preview.scope.name })
        : preview.scope.type === 'project' && preview.scope.name
          ? t('scopeProject', { name: preview.scope.name })
          : t('scopeOrganization')
    : '';

  const meta = preview ? (
    <dl className="hm-meta">
      <div>
        <dt>{t('organization')}</dt>
        <dd>
          <Avatar name={preview.organization.name} size="sm" decorative />
          <span>{preview.organization.name}</span>
        </dd>
      </div>
      {preview.invitedBy ? (
        <div>
          <dt>{t('invitedBy')}</dt>
          <dd>
            <Avatar name={preview.invitedBy.name} size="sm" decorative />
            <span>{preview.invitedBy.name}</span>
          </dd>
        </div>
      ) : null}
      <div>
        <dt>{t('role')}</dt>
        <dd>
          <Badge tone="blue">{roleLabel}</Badge>
        </dd>
      </div>
      <div>
        <dt>{t('scope')}</dt>
        <dd>{scopeLabel}</dd>
      </div>
      <div>
        <dt>{t('intendedFor')}</dt>
        <dd className="mono" dir="ltr">
          {preview.email}
        </dd>
      </div>
      <div>
        <dt>{t(screen === 'expired' ? 'expiredOn' : 'expires')}</dt>
        <dd>{f.date(preview.expiresAt, { dateStyle: 'medium' })}</dd>
      </div>
    </dl>
  ) : null;

  const head = (icon: IconName, tone: Tone, title: string, text: string) => (
    <>
      <div className={`hm-ico ${tone}`.trim()}>
        <Icon name={icon} size={26} />
      </div>
      <h1 className="hm-h">{title}</h1>
      <p className="muted" style={{ margin: '8px 0 0' }}>
        {text}
      </p>
    </>
  );

  const signedInAs = viewer ? (
    <div className="banner info" style={{ marginTop: 16 }}>
      <Icon name="info" size={16} />
      <div>
        {t('signedInAs')}{' '}
        <b className="mono" dir="ltr">
          {viewer.email}
        </b>
        . {t('limitedAccess')}
      </div>
    </div>
  ) : null;

  const signOutButton = (
    <Button
      variant="dark"
      icon="logout"
      onClick={() => (signOut.submit ? signOut.submit() : window.location.assign('/login'))}
    >
      {t('signOutAndUse')}
    </Button>
  );

  let body;
  switch (screen) {
    case 'accept':
      body = (
        <>
          {head(
            'mail',
            '',
            preview?.invitedBy
              ? t('validTitle', { inviter: preview.invitedBy.name, org: preview.organization.name })
              : t('validTitleNoInviter', { org: preview?.organization.name ?? '' }),
            t('validText'),
          )}
          {meta}
          {signedInAs}
          {error ? (
            <div className="banner danger" role="alert" style={{ marginTop: 16 }}>
              <Icon name="alert" size={16} />
              <div>{error}</div>
            </div>
          ) : null}
          <div className="hm-actions">
            <Button
              variant="dark"
              size="lg"
              icon="check"
              loading={busy}
              onClick={accept}
              id="accept-invite"
            >
              {busy ? t('accepting') : t('accept')}
            </Button>
          </div>
        </>
      );
      break;
    case 'signin':
      body = (
        <>
          {head(
            'mail',
            '',
            preview?.invitedBy
              ? t('validTitle', { inviter: preview.invitedBy.name, org: preview.organization.name })
              : t('validTitleNoInviter', { org: preview?.organization.name ?? '' }),
            t('validText'),
          )}
          {meta}
          <div className="banner info" style={{ marginTop: 16 }}>
            <Icon name="info" size={16} />
            <div>{t('signInHint', { email: preview?.email ?? '' })}</div>
          </div>
          <div className="hm-actions">
            <a className="btn btn-dark btn-lg" href={signInHref} id="sign-in-to-accept">
              <Icon name="shield" size={18} />
              <span>{t('signInToAccept')}</span>
            </a>
          </div>
          {registrationEnabled ? (
            <p className="muted" style={{ margin: '14px 0 0', fontSize: 'var(--fs-sm)' }}>
              {t('noAccountYet')}{' '}
              <a
                href={registerHref}
                id="register-to-accept"
                style={{ textDecoration: 'underline' }}
              >
                {t('createAccountToAccept')}
              </a>
            </p>
          ) : null}
        </>
      );
      break;
    case 'wrong':
      body = (
        <>
          {head(
            'users',
            'warn',
            t('wrongTitle'),
            viewer && preview
              ? t('wrongText', { invited: preview.email, current: viewer.email })
              : t('wrongTextAfter', { current: viewer?.email ?? '' }),
          )}
          {meta}
          <div className="hm-actions">{signOutButton}</div>
        </>
      );
      break;
    case 'member':
      body = (
        <>
          {head(
            'check',
            'ok',
            t('memberTitle'),
            t('memberText', { org: preview?.organization.name ?? '' }),
          )}
          {meta}
          <div className="hm-actions">
            <Button variant="dark" onClick={() => router.push('/select-organization')}>
              {t('openWorkspace')}
            </Button>
          </div>
        </>
      );
      break;
    case 'joined':
      body = (
        <div role="status">
          {head(
            'check',
            'ok',
            t('joinedTitle', { org: joinedOrg ?? preview?.organization.name ?? '' }),
            t('joinedText'),
          )}
          <div className="hm-actions">
            <Button variant="dark" onClick={() => router.push('/dashboard')}>
              {t('openWorkspace')}
            </Button>
          </div>
        </div>
      );
      break;
    default: {
      const h = HEAD[screen];
      body = h ? (
        <>
          {head(h.icon, h.tone, t(h.title), t(h.text))}
          {screen === 'expired' || screen === 'revoked' || screen === 'used' ? meta : null}
          <div className="hm-actions">
            {screen === 'used' && signedIn ? (
              <Button variant="dark" onClick={() => router.push('/select-organization')}>
                {t('openWorkspace')}
              </Button>
            ) : null}
            {screen === 'unavailable' ? (
              <Button variant="dark" onClick={() => router.refresh()}>
                {t('retry')}
              </Button>
            ) : null}
            {screen === 'unverified' ? signOutButton : null}
            {!signedIn || screen === 'expired' || screen === 'revoked' || screen === 'notfound' ? (
              <a className="btn" href="/login">
                {t('backToSignIn')}
              </a>
            ) : null}
          </div>
        </>
      ) : null;
    }
  }

  return (
    <BareFrame actions={signOut.form}>
      <div className="hm-invite card" aria-live="polite">
        {body}
      </div>
    </BareFrame>
  );
}
