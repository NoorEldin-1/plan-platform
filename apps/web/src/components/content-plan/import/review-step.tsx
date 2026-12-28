'use client';

import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Badge, Button, Checkbox, cx, Input, Modal, Textarea, type BadgeTone } from '@plan/ui';
import { PLAN_CHANNELS, type ImportField, type RowIssue } from '@plan/validation';
import type { ImportPreview, PlanPost } from '../../../lib/api/content-plan';
import { useFormat } from '../../../lib/use-format';
import { DatePicker, Select, TimeField } from '../../controls';
import { CHANNEL_INFO } from '../plan-logic';
import type { PlanPeople } from '../post-drawer';
import { useProjectName } from '../use-plan';
import { channelList, useValueOptions, type StepProps } from './steps';
import { shownCell, type ReviewRow, type RowAction, type RowKind } from './wizard-state';

const TONE: Record<RowKind, BadgeTone> = {
  fine: 'green',
  warning: 'amber',
  error: 'red',
  duplicate: 'violet',
};
const KINDS: readonly RowKind[] = ['fine', 'warning', 'error', 'duplicate'];
const PAGE = 100;

export function useIssueText() {
  const t = useTranslations('contentPlan.importing');
  const tc = useTranslations('contentPlan.columns');
  return (i: RowIssue): string =>
    i.code === 'too_long'
      ? t('issue.too_long', { field: i.field && i.field !== 'id' ? tc(i.field) : t('aCell') })
      : t(`issue.${i.code}`);
}

export function ReviewStep({
  s,
  send,
  rows,
  preview,
  projects,
  people,
}: StepProps & {
  rows: ReviewRow[];
  preview: ImportPreview;
  projects: PlanPeople[];
  people: PlanPeople[];
}) {
  const t = useTranslations('contentPlan.importing');
  const tc = useTranslations('contentPlan.columns');
  const f = useFormat();
  const issue = useIssueText();
  const options = useValueOptions(projects, people);
  const [kind, setKind] = useState<RowKind | ''>('');
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState<number | null>(null);
  const posts = new Map(preview.posts.map((p) => [p.id, p]));
  const shown = rows.filter((r) => !kind || r.kind === kind);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const at = Math.min(page, pages - 1);
  const slice = shown.slice(at * PAGE, (at + 1) * PAGE);
  const selected = rows.filter((r) => picked.has(r.row.rowNo));
  const duplicates = rows.filter((r) => r.kind === 'duplicate' && !r.ignored);
  const edited = rows.find((r) => r.row.rowNo === editing);
  const fix = (rowNo: number, field: ImportField, value: string) =>
    send({ type: 'fix', rowNo, field, value });
  const pick = (rowNos: readonly number[], on: boolean) =>
    setPicked((now) => {
      const next = new Set(now);
      for (const n of rowNos) {
        if (on) next.add(n);
        else next.delete(n);
      }
      return next;
    });
  const all = shown.length > 0 && shown.every((r) => picked.has(r.row.rowNo));
  const actions = (r: ReviewRow) => [
    ...(r.duplicate?.postId ? [{ value: 'update', label: t('action.update') }] : []),
    { value: 'insert', label: t(r.duplicate ? 'action.insertAnyway' : 'action.insert') },
    { value: 'skip', label: t(r.duplicate ? 'action.keepOld' : 'action.skip') },
  ];

  return (
    <>
      <h2 className="h2">{t('reviewTitle')}</h2>
      <p className="cp-lead">{t('reviewText')}</p>
      <div className="cp-bulk">
        {(['', ...KINDS] as const).map((k) => (
          <button
            key={k}
            type="button"
            className="chip"
            aria-pressed={kind === k}
            data-testid={`review-${k || 'all'}`}
            onClick={() => {
              setKind(k);
              setPage(0);
            }}
          >
            {t(k ? `kind.${k}` : 'kind.all')}{' '}
            <b>{f.num(k ? rows.filter((r) => r.kind === k).length : rows.length)}</b>
          </button>
        ))}
        <span className="cp-grow" />
        {selected.length > 0 ? (
          <>
            <span role="status">{t('selected', { count: selected.length })}</span>
            {(
              [
                ['ignoreSelected', true],
                ['restoreSelected', false],
              ] as const
            ).map(([key, on]) => (
              <Button
                key={key}
                size="sm"
                onClick={() => {
                  send({ type: 'ignore', rowNos: selected.map((r) => r.row.rowNo), on });
                  setPicked(new Set());
                }}
              >
                {t(key)}
              </Button>
            ))}
          </>
        ) : duplicates.length > 1 ? (
          <Select
            className="cp-sel is-wide"
            aria-label={t('allDuplicates')}
            testId="all-duplicates"
            placeholder={t('allDuplicates')}
            value=""
            options={(['update', 'insert', 'skip'] as const).map((a) => ({
              value: a,
              label: t(`duplicates.${a}`),
            }))}
            onChange={(a) =>
              send({
                type: 'action',
                rowNos: duplicates
                  .filter((r) => a !== 'update' || r.duplicate?.postId)
                  .map((r) => r.row.rowNo),
                action: a as RowAction,
              })
            }
          />
        ) : null}
      </div>
      <div className="cp-sheet" tabIndex={0} role="region" aria-label={t('reviewTitle')}>
        <table className="cp-t cp-rv" data-testid="review-table">
          <thead>
            <tr>
              <th scope="col">
                <Checkbox
                  label={<span className="sr-only">{t('selectAll')}</span>}
                  checked={all}
                  indeterminate={!all && shown.some((r) => picked.has(r.row.rowNo))}
                  onChange={(e) =>
                    pick(
                      shown.map((r) => r.row.rowNo),
                      e.target.checked,
                    )
                  }
                />
              </th>
              <th scope="col">{t('row')}</th>
              <th scope="col">{t('state')}</th>
              <th scope="col">{tc('date')}</th>
              <th scope="col">{tc('heading')}</th>
              <th scope="col">{t('note')}</th>
              <th scope="col">{t('decision')}</th>
            </tr>
          </thead>
          <tbody>
            {slice.map((r) => {
              const n = r.row.rowNo;
              const old = r.duplicate?.postId ? posts.get(r.duplicate.postId) : undefined;
              const bad = (field: ImportField) =>
                r.issues.some((i) => i.level === 'error' && i.field === field);
              return (
                <tr
                  key={n}
                  className={cx(r.ignored && 'is-off')}
                  data-testid="review-row"
                  data-row={n}
                  data-kind={r.kind}
                >
                  <td>
                    <Checkbox
                      label={<span className="sr-only">{t('selectRow', { row: n })}</span>}
                      checked={picked.has(n)}
                      onChange={(e) => pick([n], e.target.checked)}
                    />
                  </td>
                  <td>{f.num(n)}</td>
                  <td>
                    <Badge tone={TONE[r.kind]}>{t(`kind.${r.kind}`)}</Badge>
                  </td>
                  <td>
                    <LateInput
                      key={`d${shownCell(r.row, 'date', s)}`}
                      value={shownCell(r.row, 'date', s)}
                      invalid={bad('date')}
                      disabled={r.ignored}
                      dir="ltr"
                      label={t('dateOf', { row: n })}
                      placeholder="2026-12-31"
                      onDone={(v) => fix(n, 'date', v)}
                    />
                  </td>
                  <td>
                    <LateInput
                      key={`h${shownCell(r.row, 'heading', s)}`}
                      value={shownCell(r.row, 'heading', s)}
                      invalid={bad('heading')}
                      disabled={r.ignored}
                      wide
                      label={t('headingOf', { row: n })}
                      placeholder={t('writeHeading')}
                      onDone={(v) => fix(n, 'heading', v)}
                    />
                  </td>
                  <td>
                    <div className="cp-reasons">
                      {r.issues.map((i) => (
                        <span key={`${i.code}-${i.field}`}>{issue(i)}</span>
                      ))}
                      {r.duplicate ? (
                        <span>
                          {r.duplicate.kind === 'in_file'
                            ? t('sameAsRow', { row: f.num(r.duplicate.rowNo ?? 0) })
                            : t(r.duplicate.kind === 'id' ? 'sameId' : 'sameContent')}
                        </span>
                      ) : null}
                      {r.ignored ? <span>{t('willNotEnter')}</span> : null}
                      <button type="button" className="cp-text" onClick={() => setEditing(n)}>
                        {r.action === 'update' && old ? t('compare') : t('editRow')}
                      </button>
                    </div>
                  </td>
                  <td>
                    {r.ignored ? (
                      <Button
                        size="sm"
                        onClick={() => send({ type: 'ignore', rowNos: [n], on: false })}
                      >
                        {t('bringBack')}
                      </Button>
                    ) : r.kind === 'error' ? (
                      <Button
                        size="sm"
                        onClick={() => send({ type: 'ignore', rowNos: [n], on: true })}
                      >
                        {t('ignoreRow')}
                      </Button>
                    ) : (
                      <Select
                        aria-label={t('decisionOf', { row: n })}
                        value={r.action}
                        options={actions(r)}
                        onChange={(a) =>
                          send({ type: 'action', rowNos: [n], action: a as RowAction })
                        }
                      />
                    )}
                  </td>
                </tr>
              );
            })}
            {slice.length === 0 ? (
              <tr>
                <td colSpan={7} className="cp-none">
                  {t('noneOfKind')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {pages > 1 ? (
        <div className="cp-foot">
          <span className="cp-pager">
            <Button size="sm" disabled={at === 0} onClick={() => setPage(at - 1)}>
              {t('previousRows')}
            </Button>
            <span>{t('rowsPage', { page: f.num(at + 1), pages: f.num(pages) })}</span>
            <Button size="sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
              {t('nextRows')}
            </Button>
          </span>
        </div>
      ) : null}
      {edited ? (
        <RowEditor
          key={edited.row.rowNo}
          r={edited}
          s={s}
          old={edited.duplicate?.postId ? posts.get(edited.duplicate.postId) : undefined}
          options={options}
          onClose={() => setEditing(null)}
          onDone={(changed) => {
            for (const [field, value] of changed) fix(edited.row.rowNo, field, value);
            setEditing(null);
          }}
        />
      ) : null}
    </>
  );
}

/** A cell typed over in place: checked when the person leaves it, not on every letter. */
function LateInput({
  value,
  label,
  placeholder,
  invalid,
  disabled,
  wide,
  dir = 'auto',
  onDone,
}: {
  value: string;
  label: string;
  placeholder: string;
  invalid: boolean;
  disabled: boolean;
  wide?: boolean;
  dir?: 'auto' | 'ltr';
  onDone: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const done = () => text.trim() !== value && onDone(text.trim());
  return (
    <Input
      className={wide ? 'is-wide' : undefined}
      dir={dir}
      value={text}
      disabled={disabled}
      invalid={invalid}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') done();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

const EDITABLE: readonly ImportField[] = [
  'date',
  'time',
  'heading',
  'type',
  'status',
  'target',
  'owner',
  'channels',
  'caption',
  'hashtags',
  'imageBrief',
  'designUrl',
  'notes',
  'rating',
  'views',
  'engagement',
];

/** Every cell of one row, with what the plan has now next to it when the row updates a post. */
function RowEditor({
  r,
  s,
  old,
  options,
  onClose,
  onDone,
}: {
  r: ReviewRow;
  s: StepProps['s'];
  old: PlanPost | undefined;
  options: ReturnType<typeof useValueOptions>;
  onClose: () => void;
  onDone: (changed: [ImportField, string][]) => void;
}) {
  const t = useTranslations('contentPlan.importing');
  const tp = useTranslations('contentPlan');
  const f = useFormat();
  const projectName = useProjectName();
  const { data } = r.built;
  const start = (field: ImportField): string => {
    switch (field) {
      case 'type':
      case 'status':
        return typeof data[field] === 'string' ? data[field] : '';
      case 'owner':
        return typeof data.ownerMembershipId === 'string' ? data.ownerMembershipId : '';
      case 'target':
        return typeof data.projectId === 'string'
          ? `project:${data.projectId}`
          : typeof data.product === 'string'
            ? `product:${data.product}`
            : 'company';
      case 'channels':
        return ((data.channels ?? []) as { channel: string }[]).map((c) => c.channel).join(',');
      default:
        return shownCell(r.row, field, s);
    }
  };
  const [was] = useState(() => new Map(EDITABLE.map((x) => [x, start(x)])));
  const [now, setNow] = useState(was);
  const set = (field: ImportField, value: string) => setNow((m) => new Map(m).set(field, value));
  const v = (field: ImportField) => now.get(field) ?? '';
  const targets = options('target', '').filter((o) => o.value !== 'product');
  const target = v('target');
  if (target.startsWith('product:'))
    targets.unshift({ value: target, label: t('asProduct', { name: target.slice(8, 68) }) });

  const before: Partial<Record<ImportField, string>> = old
    ? {
        date: old.plannedDate,
        time: old.plannedTime ?? '',
        heading: old.heading,
        type: tp(`type.${old.type}`),
        status: tp(`status.${old.status}`),
        target: old.projectId ? (projectName(old) ?? '') : (old.product ?? tp('companyPlan')),
        owner: old.owner?.displayName ?? '',
        channels: old.channels.map((c) => CHANNEL_INFO[c.channel].name).join(', '),
        caption: old.caption,
        hashtags: old.hashtags,
        imageBrief: old.imageBrief,
        designUrl: old.designUrl ?? '',
        notes: old.notes,
        rating: old.rating ? String(old.rating) : '',
        views: old.views ? String(old.views) : '',
        engagement: old.engagement ? String(old.engagement) : '',
      }
    : {};

  const control = (field: ImportField): ReactNode => {
    const label = field === 'id' ? 'Plane ID' : tp(`columns.${field}`);
    const common = { 'aria-label': label, value: v(field) };
    switch (field) {
      case 'date':
        return /^\d{4}-\d{2}-\d{2}$/.test(v('date')) || v('date') === '' ? (
          <DatePicker {...common} onChange={(x) => set(field, x)} />
        ) : (
          <Input {...common} dir="ltr" invalid onChange={(e) => set(field, e.target.value)} />
        );
      case 'time':
        return <TimeField {...common} onChange={(x) => set(field, x)} />;
      case 'type':
      case 'status':
      case 'owner':
        return (
          <Select
            {...common}
            emptyOption={tp('none')}
            options={options(field, '')}
            onChange={(x) => set(field, x)}
          />
        );
      case 'target':
        return <Select {...common} options={targets} onChange={(x) => set(field, x)} />;
      case 'channels': {
        const on = channelList(v('channels'));
        return (
          <div className="cp-pick" role="group" aria-label={label}>
            {PLAN_CHANNELS.map((c) => (
              <button
                key={c}
                type="button"
                className="chip"
                aria-pressed={on.includes(c)}
                onClick={() =>
                  set(
                    'channels',
                    PLAN_CHANNELS.filter((x) => (x === c ? !on.includes(x) : on.includes(x))).join(
                      ',',
                    ),
                  )
                }
              >
                <bdi>{CHANNEL_INFO[c].name}</bdi>
              </button>
            ))}
          </div>
        );
      }
      case 'caption':
      case 'imageBrief':
      case 'notes':
        return (
          <Textarea {...common} dir="auto" rows={3} onChange={(e) => set(field, e.target.value)} />
        );
      default:
        return (
          <Input
            {...common}
            dir={field === 'designUrl' ? 'ltr' : 'auto'}
            onChange={(e) => set(field, e.target.value)}
          />
        );
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t('rowTitle', { row: f.num(r.row.rowNo) })}
      closeLabel={tp('close')}
      width={old ? '900px' : '640px'}
      footer={
        <>
          <Button onClick={onClose}>{tp('cancel')}</Button>
          <Button
            variant="dark"
            onClick={() =>
              onDone(EDITABLE.flatMap((x) => (v(x) === was.get(x) ? [] : [[x, v(x)]])))
            }
          >
            {t('keepChanges')}
          </Button>
        </>
      }
    >
      {old ? <p className="muted">{t('blankKeeps')}</p> : null}
      <div className={cx('cp-rowedit', old && 'has-old')}>
        {EDITABLE.map((field) => (
          <div key={field} className="cp-rowfield">
            <span className="label">{field === 'id' ? '' : tp(`columns.${field}`)}</span>
            {old ? (
              <div className="cp-old" dir="auto">
                <span className="sr-only">{t('inThePlan')} </span>
                {before[field] || <span className="muted">{tp('none')}</span>}
              </div>
            ) : null}
            {control(field)}
          </div>
        ))}
      </div>
    </Modal>
  );
}
