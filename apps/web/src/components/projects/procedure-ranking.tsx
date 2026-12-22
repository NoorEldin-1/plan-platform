'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Progress } from '@plan/ui';
import { recommendProcedureAction } from '../../app/(shell)/projects/actions';
import type { Recommendation } from '../../lib/api/procedures';
import type { ProcedureDraft } from './procedure-step';

const MERGE = /^merge:(S\d+)->(.+)$/;

/**
 * "Suggest templates" for the wizard's brief: the top three with a score bar, the reasons and suggested tailoring
 * (a chip turns the matching merge on), and a "no strong fit" banner offering the hybrid of the top two.
 */
export function ProcedureRanking({
  draft,
  set,
}: {
  draft: ProcedureDraft;
  set: (patch: Partial<ProcedureDraft>) => void;
}) {
  const t = useTranslations('procedures.ranking');
  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const [result, setResult] = useState<Recommendation | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ready = draft.brief.trim().length >= 20;

  const suggest = async () => {
    setBusy(true);
    setFailed(false);
    const res = await recommendProcedureAction(draft.brief.trim(), locale);
    setBusy(false);
    if (!res.ok) {
      setFailed(true);
      return;
    }
    setResult(res.data);
    set({ recommendationId: res.data.recommendationId });
  };

  const applyTailoring = (code: string) => {
    const m = MERGE.exec(code);
    if (!m) return;
    const key = `${m[1]}>${m[2]}`;
    const current = draft.merges[key] ?? { on: false, reason: '' };
    set({ merges: { ...draft.merges, [key]: { ...current, on: true } } });
  };

  return (
    <div className="stack" data-testid="procedure-ranking">
      <div className="row wrap gap-sm">
        <Button
          variant="dark"
          disabled={!ready || busy}
          onClick={() => void suggest()}
          data-testid="procedure-suggest"
        >
          {busy ? t('working') : t('suggest')}
        </Button>
        {!ready ? <span className="muted">{t('needBrief')}</span> : null}
        {result ? (
          <Badge tone={result.source === 'ai' ? 'violet' : 'gray'} data-testid="ranking-source">
            {result.source === 'ai' ? t('sourceAi') : t('sourceRules')}
          </Badge>
        ) : null}
      </div>
      {failed ? (
        <p className="error-text" role="alert">
          {t('failed')}
        </p>
      ) : null}
      {result?.noStrongFit ? (
        <div className="pj-override" role="status" data-testid="no-strong-fit">
          <span>
            <b>{t('noFit')}</b> {t('noFitHint')}
          </span>
          {result.hybrid ? (
            <Button
              size="sm"
              onClick={() => {
                const [first, second] = result.hybrid!;
                const primary = result.ranking.find((r) => r.code === first);
                set({
                  ...(primary ? { templateId: primary.templateId } : {}),
                  hybridCode: second,
                });
              }}
              data-testid="use-hybrid"
            >
              {t('useHybrid', { a: result.hybrid[0], b: result.hybrid[1] })}
            </Button>
          ) : null}
        </div>
      ) : null}
      {result ? (
        <ol className="pj-ranking" aria-label={t('title')}>
          {result.ranking.map((r) => (
            <li
              key={r.code}
              className="pj-rankitem"
              data-testid="ranking-item"
              data-code={r.code}
              data-score={r.score}
            >
              <div className="row wrap gap-sm">
                <b>
                  {r.code} · {locale === 'ar' ? r.nameAr : r.name}
                </b>
                <span className="muted">{t('score', { score: r.score })}</span>
                <Button
                  size="sm"
                  variant={draft.templateId === r.templateId ? 'primary' : 'default'}
                  onClick={() => set({ templateId: r.templateId })}
                  data-testid={`ranking-pick-${r.code}`}
                >
                  {draft.templateId === r.templateId ? t('picked') : t('pick')}
                </Button>
              </div>
              <Progress value={r.score / 100} label={t('score', { score: r.score })} />
              {r.reasons.length ? (
                <ul className="pj-reasons">
                  {r.reasons.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              ) : null}
              {r.tailoring.length ? (
                <div className="row wrap gap-sm">
                  <span className="muted">{t('tailoring')}</span>
                  {r.tailoring.map((x) => (
                    <button
                      key={x}
                      type="button"
                      className="chip"
                      onClick={() => applyTailoring(x)}
                      data-testid={`tailoring-${x}`}
                    >
                      {t(`hint.${x.replace(/[^A-Za-z0-9]/g, '_')}` as 'hint.merge_S4__S3')}
                    </button>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
