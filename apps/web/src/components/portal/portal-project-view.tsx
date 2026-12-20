'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Card, EmptyState } from '@plan/ui';
import { downloadAction } from '../../app/(portal)/portal/actions';
import type { PortalProject } from '../../lib/api/portal';
import { useFormat } from '../../lib/use-format';
import { DecisionControls } from './decision-controls';
import { usePortalActions } from './use-portal-actions';

export function PortalProjectView({ data }: { data: PortalProject }) {
  const t = useTranslations('portal.project');
  const ts = useTranslations('portal.status');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const { exec } = usePortalActions();
  const name = (en: string, nameAr: string | null) => (ar && nameAr ? nameAr : en);
  const { project } = data;
  const empty =
    data.milestones.length === 0 && data.deliverables.length === 0 && data.comments.length === 0;

  async function download(deliverableId: string) {
    const r = await exec(downloadAction(project.id, deliverableId), null);
    if (r.ok) window.location.assign(r.data.url);
  }

  return (
    <div data-testid="portal-project-view">
      <div className="mb">
        <Link href="/portal">{t('back')}</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{name(project.title, project.titleAr)}</h1>
          <p className="muted row gap-sm">
            <Badge>{ts(project.status)}</Badge>
            <span>
              {t('dates', {
                start: f.dateLong(project.startDate),
                end: f.dateLong(project.targetDate),
              })}
            </span>
          </p>
        </div>
      </div>

      {data.workHidden && !empty ? (
        <p className="muted" role="status" data-testid="portal-work-hidden">
          {t('workHidden')}
        </p>
      ) : null}

      {empty ? (
        <EmptyState
          icon="inbox"
          title={t('nothingTitle')}
          description={data.workHidden ? t('workHidden') : t('nothingText')}
        />
      ) : null}

      {data.milestones.length > 0 ? (
        <section className="pt-section" aria-labelledby="pt-ms">
          <h2 id="pt-ms">{t('milestones')}</h2>
          <ul className="pt-list">
            {data.milestones.map((m) => (
              <li key={m.id}>
                <Card className="pt-item" data-testid="portal-milestone">
                  <div className="row between wrap">
                    <h3>{name(m.name, m.nameAr)}</h3>
                    <Badge tone={m.status === 'achieved' ? 'green' : 'gray'}>
                      {t(`milestoneStatus.${m.status}`)}
                    </Badge>
                  </div>
                  <p className="muted" style={{ margin: 0 }}>
                    {t('due', { date: f.dateLong(m.dueDate) })}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {data.deliverables.length > 0 ? (
        <section className="pt-section" aria-labelledby="pt-dl">
          <h2 id="pt-dl">{t('deliverables')}</h2>
          <ul className="pt-list">
            {data.deliverables.map((d) => {
              const label = name(d.name, d.nameAr);
              return (
                <li key={d.id}>
                  <Card className="pt-item" data-testid="portal-deliverable">
                    <div className="row between wrap">
                      <h3>{label}</h3>
                      <Badge>{t('revision', { n: d.revision })}</Badge>
                    </div>
                    {d.file ? (
                      <div className="row wrap">
                        <span className="muted">{d.file.name}</span>
                        <Button
                          size="sm"
                          icon="download"
                          disabled={!d.file.downloadable}
                          onClick={() => void download(d.id)}
                          aria-label={t('download', { name: d.file.name })}
                          data-testid="portal-download"
                        >
                          {d.file.downloadable ? t('downloadLabel') : t('notReady')}
                        </Button>
                      </div>
                    ) : null}
                    {d.approval ? (
                      <div className="col" style={{ gap: 8 }}>
                        <p className="row gap-sm" style={{ margin: 0 }}>
                          <Badge
                            tone={
                              d.approval.status === 'approved'
                                ? 'green'
                                : d.approval.status === 'pending'
                                  ? 'amber'
                                  : 'gray'
                            }
                          >
                            {t(`approvalStatus.${d.approval.status}`)}
                          </Badge>
                          {!d.approval.current ? (
                            <span className="muted">{t('outdated')}</span>
                          ) : null}
                        </p>
                        <DecisionControls approval={d.approval} subject={label} />
                      </div>
                    ) : null}
                  </Card>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {data.comments.length > 0 ? (
        <section className="pt-section" aria-labelledby="pt-cm">
          <h2 id="pt-cm">{t('comments')}</h2>
          <ul className="pt-list">
            {data.comments.map((c) => (
              <li key={c.id}>
                <Card className="pt-comment" data-testid="portal-comment">
                  <strong>{c.authorName}</strong>{' '}
                  <span className="muted">{f.dateLong(c.createdAt)}</span>
                  <p>{c.text}</p>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
