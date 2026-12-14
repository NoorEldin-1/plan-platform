import { Icon } from '@plan/ui';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getSupportAccessApi } from '../../lib/api/support-access.server';
import { hasPermission } from '../../lib/permissions';
import { getSession } from '../../lib/session';

/**
 * Shown on every shell page while a platform operator holds active support access to this organization (spec
 * p.16: support access is explicit and visible). Any failure renders nothing: the banner never breaks a page.
 */
export async function SupportAccessBanner() {
  const session = await getSession();
  if (session.mock) return null;
  let active;
  try {
    active = (await (await getSupportAccessApi()).active()).active;
  } catch {
    return null;
  }
  if (active.length === 0) return null;
  const [t, format] = await Promise.all([getTranslations('security.banner'), getFormatter()]);
  const until = active.reduce((latest, g) => (g.expiresAt > latest ? g.expiresAt : latest), '');
  const manage = hasPermission(session.permissions, 'support_access.manage');
  return (
    <div className="banner warn" role="status" data-testid="support-access-banner">
      <Icon name="shield" />
      <div>
        <strong>{t('title')}</strong>{' '}
        <span>
          {t('text', {
            count: active.length,
            until: format.dateTime(new Date(until), { dateStyle: 'medium', timeStyle: 'short' }),
          })}
        </span>{' '}
        {manage ? (
          <a href="/admin/support-access" data-testid="support-access-manage">
            {t('manage')}
          </a>
        ) : null}
      </div>
    </div>
  );
}
