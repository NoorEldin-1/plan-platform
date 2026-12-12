'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, useTransition } from 'react';
import { Badge, Button, Card, useToast } from '@plan/ui';
import {
  downloadExportAction,
  listExportsAction,
  requestExportAction,
} from '../../app/(shell)/reports/actions';
import type { ExportJob, ReportFilters } from '../../lib/api/reports';
import { useFormat } from '../../lib/use-format';

const TONE = {
  queued: 'blue',
  running: 'blue',
  completed: 'green',
  failed: 'red',
  denied: 'red',
  expired: 'amber',
} as const;

const OPEN = (j: ExportJob): boolean => j.status === 'queued' || j.status === 'running';

/**
 * Asynchronous CSV exports of the report being viewed. The file is produced by the background worker; the list
 * refreshes itself while something is still being generated, and every download asks the API again.
 */
export function ExportsPanel({
  filters,
  initial,
}: {
  filters: ReportFilters;
  initial: ExportJob[];
}) {
  const t = useTranslations('reports.exports');
  const tr = useTranslations('reports');
  const f = useFormat();
  const toast = useToast();
  const router = useRouter();
  const [jobs, setJobs] = useState(initial);
  const [pending, run] = useTransition();

  useEffect(() => setJobs(initial), [initial]);
  const waiting = jobs.some(OPEN);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      void listExportsAction().then((r) => {
        if (r.ok) setJobs(r.data);
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [waiting]);

  const request = (): void =>
    run(async () => {
      const r = await requestExportAction(filters);
      if (!r.ok) {
        const known = ['TOO_MANY_EXPORTS', 'EXPORT_STORAGE_UNAVAILABLE'];
        toast(t(`errors.${known.includes(r.error.code) ? r.error.code : 'default'}`), {
          tone: 'red',
          icon: 'alert',
        });
        return;
      }
      toast(t('requested'), { tone: 'green', icon: 'check' });
      setJobs((cur) => [r.data, ...cur]);
      router.refresh();
    });

  const download = (id: string): void =>
    run(async () => {
      const r = await downloadExportAction(id);
      if (!r.ok) {
        toast(t('downloadFailed'), { tone: 'red', icon: 'alert' });
        router.refresh();
        return;
      }
      window.location.assign(r.data.url);
    });

  const status = (j: ExportJob): keyof typeof TONE =>
    j.status === 'completed' && !j.downloadable ? 'expired' : j.status;

  return (
    <Card
      title={t('title')}
      sub={t('sub')}
      actions={
        <Button
          variant="dark"
          size="sm"
          onClick={request}
          disabled={pending}
          data-testid="export-request"
        >
          {t('request')}
        </Button>
      }
      data-testid="exports"
    >
      {jobs.length === 0 ? (
        <p className="muted">{t('empty')}</p>
      ) : (
        <ul className="rp-list" aria-label={t('list')}>
          {jobs.map((j) => (
            <li key={j.id} className="rp-item" data-testid="export-item" data-status={status(j)}>
              <div className="rp-meta">
                <strong>{tr(`types.${j.type}`)}</strong>
                <span className="muted">
                  {new Intl.DateTimeFormat(f.intlLocale, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }).format(new Date(j.requestedAt))}
                  {j.rowCount !== null ? ` · ${t('rows', { count: f.num(j.rowCount) })}` : ''}
                  {j.scheduleId ? ` · ${t('scheduled')}` : ''}
                </span>
                {j.expiresAt && j.downloadable ? (
                  <span className="muted">
                    {t('expires', {
                      at: new Intl.DateTimeFormat(f.intlLocale, { dateStyle: 'medium' }).format(
                        new Date(j.expiresAt),
                      ),
                    })}
                  </span>
                ) : null}
              </div>
              <div className="row wrap">
                <Badge tone={TONE[status(j)]}>{t(`status.${status(j)}`)}</Badge>
                {j.downloadable ? (
                  <Button
                    size="sm"
                    onClick={() => download(j.id)}
                    disabled={pending}
                    data-testid="export-download"
                  >
                    {t('download')}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
