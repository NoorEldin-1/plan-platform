'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Drawer, Field, Input, Textarea, useToast } from '@plan/ui';
import {
  addStagesAction,
  suggestStagesAction,
} from '../../app/(shell)/projects/[id]/procedure/actions';
import type { ProjectProcedure, StageSuggestion } from '../../lib/api/procedures';
import { Select } from '../controls';
import { blankStage, nameOf, readyToAdd, rename, type DraftStage } from './extra-stages-logic';

/**
 * Extra stages for one project: suggestions made from its details, plus stages the person writes. Nothing is added
 * until they pick the stages and confirm; every name and place can be changed first.
 */
export function ExtraStagesDrawer({
  procedure: p,
  locale,
  onClose,
  onAdded,
}: {
  procedure: ProjectProcedure;
  locale: 'en' | 'ar';
  onClose: () => void;
  onAdded: (next: ProjectProcedure, count: number) => void;
}) {
  const t = useTranslations('work.extra');
  const tp = useTranslations('procedures.tab');
  const toast = useToast();
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState<'suggest' | 'add' | null>(null);
  const [source, setSource] = useState<'ai' | 'rules' | null>(null);
  const [places, setPlaces] = useState<string[]>([]);
  const [items, setItems] = useState<DraftStage[]>([]);
  const [failed, setFailed] = useState(false);

  const suggest = async (ask: string) => {
    setBusy('suggest');
    setFailed(false);
    const res = await suggestStagesAction(p.projectId, locale, ask.trim());
    setBusy(null);
    if (!res.ok) {
      setFailed(true);
      return;
    }
    setSource(res.data.source);
    setPlaces(res.data.places);
    // Stages the person wrote themselves survive a new round of suggestions.
    setItems((cur) => [
      ...res.data.items.map((s: StageSuggestion, i) => ({
        ...s,
        id: `s${Date.now()}-${i}`,
        picked: true,
        own: false,
      })),
      ...cur.filter((x) => x.own),
    ]);
  };
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void suggest('');
    // The first round runs once, when the drawer opens.
  }, []);

  const change = (id: string, patch: Partial<DraftStage>) =>
    setItems((cur) => cur.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const picked = items.filter((x) => x.picked);
  const placeOptions = places.map((code) => {
    const s = p.stages.find((x) => x.code === code);
    return { value: code, label: s ? `${code} ${locale === 'ar' ? s.nameAr : s.name}` : code };
  });

  const add = async () => {
    setBusy('add');
    const res = await addStagesAction(p.projectId, picked.map(readyToAdd));
    setBusy(null);
    if (res.ok) onAdded(res.data, picked.length);
    else toast(t('failed'), { tone: 'red', icon: 'alert' });
  };
  const valid = picked.length > 0 && picked.length <= 5 && picked.every((x) => readyToAdd(x).name);

  return (
    <Drawer
      open
      onClose={onClose}
      title={t('title')}
      closeLabel={tp('close')}
      footer={
        <Button
          variant="primary"
          disabled={!valid || busy !== null}
          loading={busy === 'add'}
          onClick={() => void add()}
          data-testid="extra-add"
        >
          {t('add', { count: picked.length })}
        </Button>
      }
    >
      <div className="stack" data-testid="extra-stages" aria-busy={busy !== null}>
        <p className="muted">{t('help')}</p>
        <Field label={t('prompt')}>
          <Textarea
            value={prompt}
            rows={2}
            maxLength={1000}
            placeholder={t('promptHint')}
            onChange={(e) => setPrompt(e.target.value)}
            data-testid="extra-prompt"
          />
        </Field>
        <div className="row wrap gap-sm">
          <Button
            size="sm"
            loading={busy === 'suggest'}
            disabled={busy !== null}
            onClick={() => void suggest(prompt)}
            data-testid="extra-suggest"
          >
            {t('suggest')}
          </Button>
          <Button
            size="sm"
            disabled={!places.length}
            onClick={() =>
              setItems((cur) => [...cur, blankStage(places.at(-1)!, `o${Date.now()}`)])
            }
            data-testid="extra-own"
          >
            {t('own')}
          </Button>
        </div>
        <div aria-live="polite">
          {busy === 'suggest' ? <p className="muted">{t('thinking')}</p> : null}
          {failed ? <p className="wk-extra-error">{t('suggestFailed')}</p> : null}
          {busy === null && source && !items.length ? (
            <p className="muted" data-testid="extra-none">
              {places.length ? t('none') : t('closed')}
            </p>
          ) : null}
        </div>
        {items.length ? (
          <ul className="wk-extra">
            {items.map((x) => (
              <li key={x.id} data-testid="extra-item">
                <Checkbox
                  label={nameOf(x, locale) || t('unnamed')}
                  checked={x.picked}
                  onChange={(e) => change(x.id, { picked: e.target.checked })}
                />
                {x.reason ? <p className="muted">{x.reason}</p> : null}
                <div className="wk-extra-fields">
                  <Field label={t('name')} required>
                    <Input
                      value={nameOf(x, locale)}
                      maxLength={200}
                      onChange={(e) => change(x.id, rename(x, e.target.value, locale))}
                    />
                  </Field>
                  <Field label={t('after')}>
                    <Select
                      aria-label={t('after')}
                      value={x.afterCode}
                      options={placeOptions}
                      onChange={(v) => change(x.id, { afterCode: v })}
                    />
                  </Field>
                </div>
                {x.own ? (
                  <Field label={t('ownTasks')} hint={t('onePerLine')}>
                    <Textarea
                      rows={3}
                      value={x.tasks.join('\n')}
                      onChange={(e) => change(x.id, { tasks: e.target.value.split('\n') })}
                    />
                  </Field>
                ) : (
                  <details>
                    <summary>
                      {t('contents', { criteria: x.criteria.length, tasks: x.tasks.length })}
                    </summary>
                    <h3>{t('criteria')}</h3>
                    <ul>
                      {x.criteria.map((c) => (
                        <li key={c.text}>{locale === 'ar' ? c.textAr : c.text}</li>
                      ))}
                    </ul>
                    {x.tasks.length ? (
                      <>
                        <h3>{t('tasks')}</h3>
                        <ul>
                          {x.tasks.map((k) => (
                            <li key={k}>{k}</li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </details>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {source && items.some((x) => !x.own) ? (
          <p className="muted wk-extra-src">{t(source === 'ai' ? 'byAi' : 'byRules')}</p>
        ) : null}
      </div>
    </Drawer>
  );
}
