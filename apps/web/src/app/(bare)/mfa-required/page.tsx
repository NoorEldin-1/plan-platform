import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BareFrame } from '../../../components/bare-frame';
import { safeReturnTo } from '../../../lib/auth/return-to';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('security.mfa');
  return { title: t('title') };
}

/**
 * Where a privileged action lands when the API answers 403 MFA_REQUIRED (task 4.8a). Signing in again makes the
 * identity provider ask for the registered second factor; a person without one registers it first.
 */
export default async function MfaRequiredPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const [t, sp] = await Promise.all([getTranslations('security.mfa'), searchParams]);
  const raw = Array.isArray(sp.returnTo) ? sp.returnTo[0] : sp.returnTo;
  const returnTo = encodeURIComponent(safeReturnTo(raw ?? null));
  return (
    <BareFrame>
      <section className="card" aria-labelledby="mfa-title" data-testid="mfa-required">
        <h1 id="mfa-title">{t('title')}</h1>
        <p>{t('text')}</p>
        <div className="row wrap">
          <a
            className="btn btn-primary"
            href={`/auth/login?step=mfa&returnTo=${returnTo}`}
            data-testid="mfa-step-up"
          >
            {t('signInAgain')}
          </a>
          <a
            className="btn"
            href={`/auth/login?step=mfa-setup&returnTo=${returnTo}`}
            data-testid="mfa-setup"
          >
            {t('setUp')}
          </a>
        </div>
        <p className="muted">{t('hint')}</p>
      </section>
    </BareFrame>
  );
}
