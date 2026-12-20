'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button, Card, Progress, useToast } from '@plan/ui';
import type { ProcedureProgress } from '../../lib/api/procedures';

/** Overview card of a procedure project: calculated progress, the status line (copyable) and a link to the tab. */
export function ProcedureCard({
  projectId,
  progress,
  locale,
}: {
  projectId: string;
  progress: ProcedureProgress;
  locale: 'en' | 'ar';
}) {
  const t = useTranslations('procedures.tab');
  const toast = useToast();
  const line = progress.statusLine[locale];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      toast(t('copied'), { tone: 'green', icon: 'check' });
    } catch {
      toast(t('copyFailed'), { tone: 'red', icon: 'alert' });
    }
  };
  return (
    <Card>
      <section className="pc-head" aria-label={t('card')} data-testid="procedure-card">
        <div className="pc-score" data-testid="procedure-progress" data-value={progress.progress}>
          <b>{progress.progress}%</b>
          <span className="muted">{t('progress')}</span>
        </div>
        <div className="pc-line">
          <Progress value={progress.progress / 100} brand label={t('progress')} />
          <p data-testid="status-line">{line}</p>
          <div className="row wrap gap-sm">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void copy()}
              data-testid="copy-status-line"
            >
              {t('copy')}
            </Button>
            <Link
              href={`/projects/${encodeURIComponent(projectId)}/procedure`}
              className="btn"
              data-testid="open-procedure"
            >
              {t('openTab')}
            </Link>
          </div>
        </div>
      </section>
    </Card>
  );
}
