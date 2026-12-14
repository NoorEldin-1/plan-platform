import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Avatar } from '@plan/ui';
import { PageHead } from '../../../components/organization/page-state';
import { getSession } from '../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account');
  return { title: t('title') };
}

const RETURN = encodeURIComponent('/account');

/**
 * Account page (reference `/account`): who is signed in, the organizations and role they hold, and the security
 * actions. Name and email belong to the identity provider; the password and second factor are changed there through
 * application-initiated actions (`/auth/login?step=password|mfa-setup`), so this page never handles credentials.
 */
export default async function AccountPage() {
  const [t, session] = await Promise.all([getTranslations('account'), getSession()]);
  const { user } = session;
  return (
    <>
      <PageHead title={t('title')} sub={t('sub')} />
      <div className="stack" style={{ gap: 24, maxWidth: 720 }}>
        <section className="card" aria-labelledby="acc-profile" data-testid="account-profile">
          <h2 id="acc-profile" className="h3">
            {t('profile')}
          </h2>
          <div className="row" style={{ gap: 16, alignItems: 'center' }}>
            <Avatar name={user.name} initials={user.initials} color={user.color} size="lg" />
            <dl className="stack" style={{ gap: 4, margin: 0 }}>
              <div>
                <dt className="muted">{t('name')}</dt>
                <dd dir="auto" style={{ margin: 0 }} data-testid="account-name">
                  {user.name}
                </dd>
              </div>
              <div>
                <dt className="muted">{t('email')}</dt>
                <dd dir="ltr" style={{ margin: 0 }} data-testid="account-email">
                  {user.email}
                </dd>
              </div>
              {user.title ? (
                <div>
                  <dt className="muted">{t('jobTitle')}</dt>
                  <dd dir="auto" style={{ margin: 0 }}>
                    {user.title}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
          <p className="muted">{t('identityHint')}</p>
        </section>

        <section className="card" aria-labelledby="acc-orgs" data-testid="account-organizations">
          <h2 id="acc-orgs" className="h3">
            {t('organizations')}
          </h2>
          <ul className="stack" style={{ gap: 8, listStyle: 'none', padding: 0, margin: 0 }}>
            {session.organizations.map((o) => (
              <li key={o.id} className="row" style={{ gap: 12, alignItems: 'center' }}>
                <Avatar name={o.name} initials={o.initials} color={o.color} size="sm" decorative />
                <b dir="auto">{o.name}</b>
                <span className="muted" dir="auto">
                  {o.id === session.organization.id ? session.roleLabel : o.roleLabel}
                </span>
                {o.id === session.organization.id ? (
                  <span className="badge">{t('current')}</span>
                ) : null}
              </li>
            ))}
          </ul>
          {session.organizations.length > 1 ? (
            <Link className="btn" href="/select-organization">
              {t('switchOrganization')}
            </Link>
          ) : null}
        </section>

        <section className="card" aria-labelledby="acc-security" data-testid="account-security">
          <h2 id="acc-security" className="h3">
            {t('security')}
          </h2>
          <p className="muted">{t('securityHint')}</p>
          {session.mock ? (
            <p className="muted">{t('mockHint')}</p>
          ) : (
            <div className="row wrap" style={{ gap: 8 }}>
              <a
                className="btn"
                href={`/auth/login?step=password&returnTo=${RETURN}`}
                data-testid="account-change-password"
              >
                {t('changePassword')}
              </a>
              <a
                className="btn"
                href={`/auth/login?step=mfa-setup&returnTo=${RETURN}`}
                data-testid="account-setup-mfa"
              >
                {t('setUpMfa')}
              </a>
            </div>
          )}
        </section>

        <section className="card" aria-labelledby="acc-prefs">
          <h2 id="acc-prefs" className="h3">
            {t('preferences')}
          </h2>
          <p className="muted">{t('preferencesHint')}</p>
          <Link className="btn" href="/notifications">
            {t('notifications')}
          </Link>
        </section>
      </div>
    </>
  );
}
