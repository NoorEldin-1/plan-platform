'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Card, type BadgeTone } from '@plan/ui';
import { analyzeProjectAction } from '../../app/(shell)/projects/[id]/analysis-actions';
import type { AnalysisStatus, ProjectAnalysis } from '../../lib/api/project-analysis';
import { useFormat } from '../../lib/use-format';

const TONE: Record<AnalysisStatus, BadgeTone> = {
  not_started: 'gray',
  on_track: 'green',
  at_risk: 'amber',
  late: 'red',
  done: 'green',
};

/** "Analyse the project": where it stands, its top risks, why it is late and what to do next. Changes nothing. */
export function ProjectAnalysisCard({ projectId }: { projectId: string }) {
  const t = useTranslations('projects.analysis');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const f = useFormat();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [a, setA] = useState<ProjectAnalysis | null>(null);

  const analyze = async () => {
    setBusy(true);
    setFailed(false);
    const res = await analyzeProjectAction(projectId, locale);
    setBusy(false);
    if (res.ok) setA(res.data);
    else setFailed(true);
  };

  return (
    <Card className="mb pa" data-testid="project-analysis" aria-busy={busy}>
      <div className="pa-head">
        <div>
          <h2>{t('title')}</h2>
          <p className="muted">{t('sub')}</p>
        </div>
        <Button
          variant={a ? undefined : 'dark'}
          loading={busy}
          onClick={() => void analyze()}
          data-testid="analyze-project"
        >
          {a ? t('again') : t('run')}
        </Button>
      </div>
      <div aria-live="polite">
        {failed ? (
          <p className="pa-error" data-testid="analysis-failed">
            {t('failed')}
          </p>
        ) : null}
        {a ? (
          <div className="pa-body" data-testid="analysis-result" data-source={a.source}>
            <div className="pa-lead">
              <p className="pa-headline">
                <Badge tone={TONE[a.status]}>{t(`status.${a.status}`)}</Badge>
                <b>{a.headline}</b>
              </p>
              <p>{a.summary}</p>
            </div>
            <div className="pa-cols">
              <section aria-label={t('risks')}>
                <h3>{t('risks')}</h3>
                {a.risks.length ? (
                  <ol className="pa-risks">
                    {a.risks.map((r) => (
                      <li key={r.title}>
                        <b>{r.title}</b>
                        <span className="muted">{r.why}</span>
                        <span>{r.action}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="muted">{t('noRisks')}</p>
                )}
              </section>
              <section aria-label={t('delays')}>
                <h3>{t('delays')}</h3>
                {a.delays.length ? (
                  <ul>
                    {a.delays.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">{t('noDelays')}</p>
                )}
              </section>
              <section aria-label={t('nextSteps')}>
                <h3>{t('nextSteps')}</h3>
                {a.nextSteps.length ? (
                  <ol>
                    {a.nextSteps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                ) : (
                  <p className="muted">{t('noSteps')}</p>
                )}
              </section>
            </div>
            <p className="muted pa-foot">
              {t(a.source === 'ai' ? 'byAi' : 'byRules')}{' '}
              {f.date(a.generatedAt, {
                hour: '2-digit',
                minute: '2-digit',
                day: 'numeric',
                month: 'short',
              })}
            </p>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
