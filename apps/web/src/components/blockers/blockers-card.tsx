import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { Blocker } from '../../lib/api/blockers';
import { getFormat } from '../../lib/server-format';
import './blockers.css';

const IMPACT_TONE = { high: 'red', medium: 'amber', low: 'gray' } as const;
const SHOWN = 6;

/**
 * "Needs attention" for people who assign work: the tasks their projects have blocked right now, with what the
 * person who flagged them said. The API already limited the list to projects the caller may manage.
 */
export async function BlockersCard({ items }: { items: Blocker[] }) {
  const [t, locale, f] = await Promise.all([getTranslations('blockers'), getLocale(), getFormat()]);
  const ar = locale === 'ar';
  return (
    <Card title={t('card.title')} sub={t('card.sub')} data-testid="home-blockers">
      {items.length === 0 ? (
        <EmptyState icon="check" title={t('card.emptyTitle')} description={t('card.emptyText')} />
      ) : (
        <ul className="bl-list" aria-label={t('card.title')} data-testid="blocker-list">
          {items.slice(0, SHOWN).map((b) => (
            <li key={b.taskId} className="bl-row" data-testid="blocker">
              <div className="bl-head">
                <Link href={`/tasks/${b.taskId}`}>
                  <span className="muted">{b.taskCode}</span> {b.taskTitle}
                </Link>
                {b.impact ? (
                  <Badge tone={IMPACT_TONE[b.impact]} dot>
                    {t(`impact.${b.impact}`)}
                  </Badge>
                ) : null}
              </div>
              {b.reason ? (
                <p className="bl-reason" dir="auto">
                  {b.reason}
                </p>
              ) : null}
              <span className="bl-meta muted">
                {ar && b.project.titleAr ? b.project.titleAr : b.project.title}
                {b.flaggedBy ? ` · ${t('card.by', { name: b.flaggedBy.displayName })}` : ''}
                {b.flaggedAt ? ` · ${f.rel(b.flaggedAt)}` : ''}
                {b.unblocker ? ` · ${t('card.unblocker', { name: b.unblocker.displayName })}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {items.length > SHOWN ? (
        <p className="hint" style={{ margin: '8px 14px' }}>
          {t('card.more', { count: f.num(items.length - SHOWN) })}
        </p>
      ) : null}
    </Card>
  );
}
