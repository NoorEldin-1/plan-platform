'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState, type Dispatch, type DragEvent } from 'react';
import { Button, cx, Icon, RadioGroup, Radio } from '@plan/ui';
import {
  cellText,
  findChannel,
  splitValues,
  IMPORT_FIELDS,
  IMPORT_MAX_ROWS,
  PLAN_CHANNELS,
  PLAN_STATUSES,
  PLAN_TYPES,
  type DateOrder,
  type ImportField,
  type KnownNames,
} from '@plan/validation';
import { useFormat } from '../../../lib/use-format';
import { Select } from '../../controls';
import { CHANNEL_INFO } from '../plan-logic';
import type { PlanPeople } from '../post-drawer';
import { columnLetter } from './read-file';
import {
  ambiguousSample,
  chosenRows,
  isAmbiguous,
  monthsOf,
  shownCell,
  valueQuestions,
  type ValueQuestion,
  type WizardEvent,
  type WizardState,
} from './wizard-state';

export interface StepProps {
  s: WizardState;
  send: Dispatch<WizardEvent>;
}

export function FileStep({
  s,
  send,
  reading,
  onFile,
  onTemplate,
}: StepProps & { reading: boolean; onFile: (file: File) => void; onTemplate: () => void }) {
  const t = useTranslations('contentPlan.importing');
  const f = useFormat();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files[0];
    if (file && !reading) onFile(file);
  };
  const picker = (
    <input
      ref={input}
      type="file"
      hidden
      accept=".xlsx,.xlsm,.xls,.csv,.tsv,.txt"
      aria-label={t('choose')}
      data-testid="import-file"
      onChange={(e) => {
        const file = e.target.files?.[0];
        // Cleared, so the same file can be chosen again after it was corrected.
        e.target.value = '';
        if (file) onFile(file);
      }}
    />
  );
  if (s.sheets.length === 0) {
    return (
      <>
        <h2 className="h2">{t('fileTitle')}</h2>
        <p className="cp-lead">{t('fileText')}</p>
        <div
          className={cx('cp-drop', over && 'is-over')}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={drop}
        >
          <Icon name="upload" size={28} />
          <strong>{t('dropHere')}</strong>
          <p>{t('kinds')}</p>
          {picker}
          <Button variant="dark" loading={reading} onClick={() => input.current?.click()}>
            {t('choose')}
          </Button>
          <button type="button" className="cp-text" onClick={onTemplate}>
            {t('template')}
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <h2 className="h2">{t('sheetTitle')}</h2>
      <p className="cp-lead">{t('sheetText')}</p>
      <div className="banner cp-note" data-testid="import-filename">
        <Icon name="file" size={20} />
        <strong className="cp-grow">
          <bdi>{s.fileName}</bdi>
        </strong>
        {picker}
        <Button size="sm" loading={reading} onClick={() => input.current?.click()}>
          {t('another')}
        </Button>
      </div>
      <div className="cp-pick" role="group" aria-label={t('sheetTitle')}>
        {s.sheets.map((x, i) => (
          <button
            key={`${i}-${x.name}`}
            type="button"
            className="chip"
            aria-pressed={i === s.sheet}
            onClick={() => send({ type: 'sheet', index: i })}
          >
            <bdi>{x.name}</bdi>
          </button>
        ))}
      </div>
      <p className="muted" role="status">
        {s.table ? t('rowsFound', { count: s.table.rows.length }) : t('noTable')}
      </p>
      {s.table && s.table.rows.length > IMPORT_MAX_ROWS ? (
        <p className="muted">{t('tooMany', { max: f.num(IMPORT_MAX_ROWS) })}</p>
      ) : null}
    </>
  );
}

export function ColumnsStep({ s, send }: StepProps) {
  const t = useTranslations('contentPlan.importing');
  const tc = useTranslations('contentPlan.columns');
  const f = useFormat();
  const table = s.table!;
  const label = (field: ImportField) => (field === 'id' ? 'Plane ID' : tc(field));
  const months = monthsOf(s);
  const rows = chosenRows(s).length;
  const monthOptions = months.map((m) => ({
    value: m.month,
    label: t('monthRows', {
      month: f.date(`${m.month}-01`, { month: 'long', year: 'numeric' }),
      count: f.num(m.count),
    }),
  }));
  const range = s.range ?? { from: months[0]?.month ?? '', to: months.at(-1)?.month ?? '' };
  return (
    <>
      <h2 className="h2">{t('columnsTitle')}</h2>
      <p className="cp-lead">{s.remembered ? t('columnsRemembered') : t('columnsText')}</p>
      {!s.mapping.includes('date') || !s.mapping.includes('heading') ? (
        <div className="banner warn cp-note" role="status">
          <Icon name="alert" size={18} />
          <span>{t('needsColumns')}</span>
        </div>
      ) : null}
      {s.mapping.includes('date') && isAmbiguous(s) ? (
        <div className="banner cp-note cp-ask" data-testid="date-order">
          <div>
            <strong>{t('orderTitle', { sample: ambiguousSample(s) })}</strong>
            <RadioGroup
              value={s.order ?? ''}
              onChange={(v) => send({ type: 'order', order: v as DateOrder })}
              orientation="horizontal"
              aria-label={t('orderLabel')}
            >
              <Radio value="dmy" label={t('dayFirst')} />
              <Radio value="mdy" label={t('monthFirst')} />
            </RadioGroup>
          </div>
        </div>
      ) : null}
      {table.rows.length > IMPORT_MAX_ROWS && months.length > 0 ? (
        <div className="banner cp-note cp-ask" data-testid="month-range">
          <div>
            <strong>{t('rangeTitle', { max: IMPORT_MAX_ROWS })}</strong>
            <div className="row wrap">
              <Select
                aria-label={t('rangeFrom')}
                value={range.from}
                options={monthOptions}
                onChange={(from) =>
                  send({ type: 'range', range: { from, to: range.to < from ? from : range.to } })
                }
              />
              <Select
                aria-label={t('rangeTo')}
                value={range.to}
                options={monthOptions}
                onChange={(to) =>
                  send({ type: 'range', range: { from: range.from > to ? to : range.from, to } })
                }
              />
              <span role="status">{t('rangeRows', { count: rows })}</span>
            </div>
          </div>
        </div>
      ) : null}
      <div className="cp-sheet is-auto" tabIndex={0} role="region" aria-label={t('columnsTitle')}>
        <table className="cp-t cp-map">
          <thead>
            <tr>
              <th scope="col">{t('sheetColumn')}</th>
              <th scope="col">{t('example')}</th>
              <th scope="col">{t('planField')}</th>
            </tr>
          </thead>
          <tbody>
            {table.headers.map((h, i) => {
              const name = h || t('unnamed', { letter: columnLetter(i) });
              const sample = table.rows.find((r) => cellText(r.cells[i]));
              const field = s.mapping[i] ?? null;
              return (
                <tr key={i} className={cx(!field && 'is-off')}>
                  <td>
                    <strong dir="auto">{name}</strong>
                  </td>
                  <td>
                    <div className="cp-clamp" dir="auto">
                      {sample
                        ? field
                          ? shownCell(sample, field, s)
                          : cellText(sample.cells[i])
                        : t('emptyColumn')}
                    </div>
                  </td>
                  <td>
                    <Select
                      aria-label={t('fieldFor', { column: name })}
                      testId={`map-${i}`}
                      value={field ?? ''}
                      emptyOption={t('ignoreColumn')}
                      options={IMPORT_FIELDS.map((v) => ({ value: v, label: label(v) }))}
                      onChange={(v) =>
                        send({
                          type: 'column',
                          index: i,
                          field: IMPORT_FIELDS.find((x) => x === v) ?? null,
                        })
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Values of a choice in our words, for the select of one question. */
export function useValueOptions(projects: PlanPeople[], people: PlanPeople[]) {
  const t = useTranslations('contentPlan');
  return (field: ValueQuestion['field'], text: string): { value: string; label: string }[] => {
    switch (field) {
      case 'channels':
        return PLAN_CHANNELS.map((c) => ({ value: c, label: CHANNEL_INFO[c].name }));
      case 'type':
        return PLAN_TYPES.map((v) => ({ value: v, label: t(`type.${v}`) }));
      case 'status':
        return PLAN_STATUSES.map((v) => ({ value: v, label: t(`status.${v}`) }));
      case 'owner':
        return people.map((p) => ({ value: p.id, label: p.name }));
      case 'target':
        return [
          { value: 'product', label: t('importing.asProduct', { name: text.slice(0, 60) }) },
          { value: 'company', label: t('companyPlan') },
          ...projects.map((p) => ({ value: `project:${p.id}`, label: p.name })),
        ];
    }
  };
}

const IGNORE = '__ignore';
export function ValuesStep({
  s,
  send,
  known,
  projects,
  people,
}: StepProps & { known: KnownNames; projects: PlanPeople[]; people: PlanPeople[] }) {
  const t = useTranslations('contentPlan.importing');
  const tc = useTranslations('contentPlan.columns');
  const options = useValueOptions(projects, people);
  // The order is taken once: a row must not jump away while its choice is being made.
  const [order] = useState(() => valueQuestions(s, known).map((q) => `${q.field}:${q.key}`));
  const questions = new Map(valueQuestions(s, known).map((q) => [`${q.field}:${q.key}`, q]));
  const open = [...questions.values()].filter((q) => q.chosen === undefined).length;
  return (
    <>
      <h2 className="h2">{t('valuesTitle')}</h2>
      <p className="cp-lead">{t('valuesText')}</p>
      {open > 0 ? (
        <p className="cp-sub is-late" role="status">
          {t('valuesOpen', { count: open })}
        </p>
      ) : null}
      <div className="cp-sheet is-auto" tabIndex={0} role="region" aria-label={t('valuesTitle')}>
        <table className="cp-t cp-map">
          <thead>
            <tr>
              <th scope="col">{t('planField')}</th>
              <th scope="col">{t('written')}</th>
              <th scope="col" className="cp-count">
                {t('foundIn')}
              </th>
              <th scope="col">{t('becomes')}</th>
            </tr>
          </thead>
          <tbody>
            {order.map((id) => {
              const q = questions.get(id);
              if (!q) return null;
              return (
                <tr key={id} className={cx(q.chosen === null && 'is-off')}>
                  <td className="cp-nowrap">{tc(q.field)}</td>
                  <td>
                    <strong dir="auto" className="cp-clamp">
                      {q.text}
                    </strong>
                  </td>
                  <td className="cp-nowrap cp-count">{t('rows', { count: q.count })}</td>
                  <td>
                    <Select
                      aria-label={t('meaningOf', { value: q.text.slice(0, 80) })}
                      invalid={q.chosen === undefined}
                      placeholder={t('chooseValue')}
                      value={q.chosen === null ? IGNORE : (q.chosen ?? '')}
                      options={[
                        ...options(q.field, q.text),
                        { value: IGNORE, label: t('ignoreValue') },
                      ]}
                      onChange={(v) =>
                        send({
                          type: 'value',
                          field: q.field,
                          key: q.key,
                          value: v === IGNORE ? null : v,
                        })
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
export const channelList = (text: string): string[] =>
  splitValues(text)
    .map((x) => findChannel(x))
    .filter((c): c is NonNullable<typeof c> => c !== null);
