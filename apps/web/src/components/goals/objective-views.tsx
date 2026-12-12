import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, Progress } from '@plan/ui';
import { percent, type Confidence, type KeyResult, type Objective } from '../../lib/api/goals';
import { getFormat } from '../../lib/server-format';
import { CheckInForm } from './goal-forms';
import './goals.css';

const tone = (c: Confidence | null): 'green' | 'amber' | 'red' | 'gray' =>
  c === 'on_track' ? 'green' : c === 'at_risk' ? 'amber' : c === 'off_track' ? 'red' : 'gray';

/** The objective rows of `/goals`: title, department, period, rolled-up progress and confidence. */
export async function ObjectiveList({ items }: { items: Objective[] }) {
  const t = await getTranslations('goals');
  const f = await getFormat();
  return (
    <ul className="gl-list" data-testid="objective-list">
      {items.map((o) => (
        <li key={o.id}>
          <Card className="gl-card" data-testid="objective-row">
            <div className="row between wrap">
              <h2 className="h3">
                <Link href={`/goals/${o.id}`} dir="auto">
                  {o.title}
                </Link>
              </h2>
              <span className="gl-meta">
                <Badge tone={o.status === 'active' ? 'dark' : 'gray'}>
                  {t(`status.${o.status}`)}
                </Badge>
                {o.confidence ? (
                  <Badge tone={tone(o.confidence)}>{t(`confidence.${o.confidence}`)}</Badge>
                ) : null}
              </span>
            </div>
            <Progress
              value={percent(o.progress) / 100}
              label={t('progressOf', { title: o.title })}
            />
            <div className="gl-meta muted">
              <span>
                {o.progress === null ? t('noKeyResults') : f.pct(percent(o.progress) / 100)}
              </span>
              <span>{o.department?.name ?? t('wholeOrganization')}</span>
              <span>
                {f.date(o.periodStart)} – {f.date(o.periodEnd)}
              </span>
              <span dir="auto">{o.owner.displayName}</span>
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}

/** One key result with its progress and (when allowed) the check-in form. */
export async function KeyResultRow({ kr }: { kr: KeyResult }) {
  const t = await getTranslations('goals');
  const f = await getFormat();
  return (
    <li className="gl-kr" data-testid="key-result">
      <div className="row between wrap">
        <b dir="auto">{kr.title}</b>
        <Badge tone={tone(kr.confidence)}>{t(`confidence.${kr.confidence}`)}</Badge>
      </div>
      <Progress value={percent(kr.progress) / 100} label={t('progressOf', { title: kr.title })} />
      <div className="gl-meta muted">
        <span>
          {t('valueOf', {
            current: f.num(Number(kr.currentValue)),
            target: f.num(Number(kr.targetValue)),
          })}
        </span>
        <span>{f.pct(percent(kr.progress) / 100)}</span>
        <span dir="auto">{kr.owner.displayName}</span>
      </div>
      {kr.canCheckIn ? <CheckInForm keyResultId={kr.id} current={kr.currentValue} /> : null}
    </li>
  );
}
