'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Button, cx, Icon, LoadingState, useConfirm, useToast } from '@plan/ui';
import {
  cellText,
  headerSignature,
  IMPORT_MAX_ROWS,
  toCsv,
  type IssueCode,
  type KnownNames,
} from '@plan/validation';
import {
  commitImportAction,
  getImportAction,
  lastMappingAction,
  previewImportAction,
  stageRowsAction,
  startImportAction,
  undoImportAction,
} from '../../../app/(shell)/studio/plan/actions';
import type { ActionResult } from '../../../lib/api/org';
import type { ImportPreview, ImportResult } from '../../../lib/api/content-plan';
import { useFormat } from '../../../lib/use-format';
import { download, xlsxOf } from '../export-file';
import { COLUMNS } from '../plan-logic';
import type { PlanPeople } from '../post-drawer';
import { attempt, useLeaveGuard, usePlanErrors } from '../use-plan';
import { FileError, readFile, tableOf } from './read-file';
import { ReviewStep, useIssueText } from './review-step';
import { ColumnsStep, FileStep, ValuesStep } from './steps';
import {
  buildOne,
  chosenRows,
  chunkRows,
  countRows,
  dateOrder,
  initialState,
  readRemembered,
  reviewRows,
  stagedRow,
  STEPS,
  valueQuestions,
  wizard,
  type Step,
} from './wizard-state';

/** What the server holds of this import: which rows, as sent, so only changed rows are sent again. */
interface Staged {
  id: string;
  key: string;
  rows: Map<number, string>;
}

export function ImportWizard({
  projects,
  names,
  people,
}: {
  projects: PlanPeople[];
  names: KnownNames['projects'];
  people: PlanPeople[];
}) {
  const t = useTranslations('contentPlan.importing');
  const tp = useTranslations('contentPlan');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const toast = useToast();
  const confirm = useConfirm();
  const errors = usePlanErrors();
  const issueText = useIssueText();
  const [s, send] = useReducer(wizard, initialState);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ key: string; preview: ImportPreview } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const staged = useRef<Staged | null>(null);
  const running = useRef(false);
  const top = useRef<HTMLDivElement>(null);
  const recalled = useRef<unknown>(null);
  useLeaveGuard(s.sheets.length > 0 && result === null);

  const known: KnownNames = useMemo(() => ({ projects: names, owners: people }), [names, people]);
  const inReview = s.step === 'review' || s.step === 'confirm';
  // What the server has to know: which import this is, and every row as it would be sent.
  const importKey = JSON.stringify([s.fileName, s.sheet, s.mapping, s.values, s.order, s.range]);
  const wanted = useMemo(
    () =>
      inReview && !result
        ? chosenRows(s).map((row) => stagedRow(row, buildOne(row, s, known)))
        : [],
    [inReview, result, importKey, s.fixes, s.table, known],
  );
  const contentKey = useMemo(() => JSON.stringify(wanted), [wanted]);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (wanted.length === 0 || checked?.key === contentKey) return;
    let stopped = false;
    const fail = (e: Extract<ActionResult<never>, { ok: false }>['error']) => {
      if (stopped) return;
      setProgress(null);
      setFailed(errors.text(e));
    };
    const sync = async () => {
      setFailed(null);
      let now = staged.current;
      if (!now || now.key !== importKey) {
        const res = await attempt(() =>
          startImportAction({
            fileName: s.fileName.slice(-255),
            sheetName: (s.sheets[s.sheet]?.name ?? '').slice(0, 255),
            headerSignature: headerSignature(s.table?.headers ?? []),
            mapping: { columns: s.mapping, values: s.values, order: s.order },
          }),
        );
        if (!res.ok) return fail(res.error);
        if (stopped) return;
        now = { id: res.data.id, key: importKey, rows: new Map() };
        staged.current = now;
      }
      const target = now;
      const changed = wanted.filter((r) => target.rows.get(r.rowNo) !== JSON.stringify(r));
      let done = 0;
      for (const chunk of chunkRows(changed)) {
        if (changed.length > 100) setProgress({ done, total: changed.length });
        const res = await attempt(() => stageRowsAction(target.id, chunk));
        if (!res.ok) return fail(res.error);
        for (const r of chunk) target.rows.set(r.rowNo, JSON.stringify(r));
        done += chunk.length;
        if (stopped) return;
      }
      const res = await attempt(() => previewImportAction(target.id));
      if (stopped) return;
      if (!res.ok) return fail(res.error);
      setProgress(null);
      setChecked({ key: contentKey, preview: res.data });
    };
    void sync();
    return () => {
      stopped = true;
    };
  }, [contentKey, importKey, retry]);

  const fresh = checked !== null && checked.key === contentKey;
  const rows = useMemo(
    () => (inReview ? reviewRows(s, known, checked?.preview ?? null) : []),
    [inReview, s, known, checked],
  );
  const counts = useMemo(() => countRows(rows), [rows]);

  const go = (step: Step) => {
    setFailed(null);
    send({ type: 'step', step });
    requestAnimationFrame(() => {
      top.current?.scrollIntoView({ block: 'nearest' });
      top.current?.focus({ preventScroll: true });
    });
  };
  const recall = async (headers: readonly string[]) => {
    const res = await attempt(() => lastMappingAction(headerSignature(headers)));
    const choices = res.ok ? readRemembered(res.data.mapping, headers.length) : null;
    if (choices) send({ type: 'recall', choices });
  };
  const open = async (file: File) => {
    if (running.current) return;
    running.current = true;
    setReading(true);
    setFailed(null);
    try {
      const sheets = await readFile(file);
      if (!sheets.some((x) => tableOf(x.data))) throw new FileError('empty');
      staged.current = null;
      setChecked(null);
      send({ type: 'loaded', fileName: file.name, sheets });
    } catch (e) {
      setFailed(t(`file.${e instanceof FileError ? e.problem : 'broken'}`));
    } finally {
      running.current = false;
      setReading(false);
    }
  };
  const template = async () => {
    try {
      const header = COLUMNS.map((c) => tp(`columns.${c}`));
      const blob = await xlsxOf([{ name: tp('tabs.plan'), table: { header, rows: [] } }], ar);
      download(blob, 'content-plan-template.xlsx');
    } catch {
      toast(tp('exporting.failed'), { tone: 'red', icon: 'alert' });
    }
  };

  const commit = async () => {
    const id = staged.current?.id;
    if (running.current || !id || !fresh) return;
    running.current = true;
    setBusy(true);
    setFailed(null);
    const decisions = rows.map((r) => ({ rowNo: r.row.rowNo, action: r.action }));
    let res = await attempt(() => commitImportAction(id, decisions));
    if (!res.ok) {
      // The answer may be lost although the import went through: look before offering to send again.
      const now = await attempt(() => getImportAction(id));
      if (now.ok && now.data.status === 'committed') res = now;
    }
    running.current = false;
    setBusy(false);
    if (res.ok) setResult(res.data);
    else setFailed(errors.text(res.error));
  };
  const undo = async () => {
    if (!result || running.current) return;
    const ok = await confirm({
      title: t('undoTitle'),
      text: t('undoText', { inserted: result.inserted, updated: result.updated }),
      confirmLabel: t('undo'),
      cancelLabel: tp('cancel'),
      danger: true,
    });
    if (!ok || running.current) return;
    running.current = true;
    setBusy(true);
    let res = await attempt(() => undoImportAction(result.id));
    if (!res.ok) {
      const now = await attempt(() => getImportAction(result.id));
      if (now.ok && now.data.status === 'undone') res = now;
    }
    running.current = false;
    setBusy(false);
    if (res.ok) setResult({ ...result, status: 'undone', kept: res.data.kept });
    else errors.fail(res.error);
  };
  const reason = (code: string): string =>
    t.has(`skipped.${code}`)
      ? t(`skipped.${code}`)
      : t.has(`issue.${code}`)
        ? issueText({ level: 'error', code: code as IssueCode, field: null })
        : t('skipped.ignored');
  const report = () => {
    if (!result || !s.table) return;
    const cells = new Map(s.table.rows.map((r) => [r.rowNo, r.cells]));
    const width = s.table.headers.length;
    const csv = toCsv([
      [t('row'), t('reason'), ...s.table.headers],
      ...result.notImported.map((x) => [
        String(x.rowNo),
        reason(x.reason),
        ...Array.from({ length: width }, (_, i) => cellText(cells.get(x.rowNo)?.[i])),
      ]),
    ]);
    download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'content-plan-not-imported.csv');
  };

  const asks = (s.step === 'columns' || s.step === 'values') && valueQuestions(s, known).length > 0;
  const next = () => {
    if (s.step === 'file') {
      go('columns');
      if (s.table && recalled.current !== s.table) {
        recalled.current = s.table;
        void recall(s.table.headers);
      }
    } else if (s.step === 'columns') go(asks ? 'values' : 'review');
    else if (s.step === 'values') go('review');
    else if (s.step === 'review') go('confirm');
  };
  const back = () => {
    if (s.step === 'columns') go('file');
    else if (s.step === 'values') go('columns');
    else if (s.step === 'review') go(valueQuestions(s, known).length > 0 ? 'values' : 'columns');
    else if (s.step === 'confirm') go('review');
  };
  const chosen = s.step === 'columns' ? chosenRows(s).length : 0;
  const ready =
    s.step === 'file'
      ? s.table !== null
      : s.step === 'columns'
        ? s.mapping.includes('date') &&
          s.mapping.includes('heading') &&
          dateOrder(s) !== null &&
          chosen > 0 &&
          chosen <= IMPORT_MAX_ROWS
        : s.step === 'review'
          ? fresh
          : true;
  const total = counts.insert + counts.update;
  const at = STEPS.indexOf(s.step);
  const planLink = result?.firstDate
    ? `/studio/plan?month=${result.firstDate.slice(0, 7)}`
    : '/studio/plan';

  return (
    <div className="cp cp-wz" data-testid="import-wizard" ref={top} tabIndex={-1}>
      <ol className="cp-steps">
        {STEPS.map((step, i) => (
          <li
            key={step}
            className={cx(result || i < at ? 'ok' : i === at && 'on')}
            aria-current={!result && i === at ? 'step' : undefined}
          >
            {t(`step.${step}`)}
          </li>
        ))}
      </ol>
      {failed ? (
        <div className="banner danger cp-note" role="alert" data-testid="import-error">
          <Icon name="alert" size={18} />
          <span className="cp-grow">{failed}</span>
          {s.step === 'review' && !fresh ? (
            <Button size="sm" onClick={() => setRetry((n) => n + 1)}>
              {t('again')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {result ? (
        <section data-testid="import-done">
          <h2 className="h2">{t(result.status === 'undone' ? 'undoneTitle' : 'doneTitle')}</h2>
          <p className="cp-lead">
            {result.status === 'undone'
              ? t('undoneText')
              : t('doneText', { inserted: result.inserted, updated: result.updated })}
          </p>
          {result.kept && result.kept.length > 0 ? (
            <div className="banner warn cp-note">
              <Icon name="alert" size={18} />
              <span>
                {t('kept', {
                  count: result.kept.length,
                  rows: result.kept.map((k) => f.num(k.rowNo)).join(', '),
                })}
              </span>
            </div>
          ) : null}
          <div className="row wrap">
            <Link href={planLink} className="btn btn-dark">
              {t('openPlan')}
            </Link>
            {result.status === 'committed' && result.inserted + result.updated > 0 ? (
              <Button icon="history" loading={busy} onClick={() => void undo()}>
                {t('undo')}
              </Button>
            ) : null}
            {result.notImported.length > 0 ? (
              <Button variant="ghost" icon="download" onClick={report}>
                {t('report', { count: result.notImported.length })}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              onClick={() => {
                staged.current = null;
                setChecked(null);
                setResult(null);
                send({ type: 'reset' });
              }}
            >
              {t('anotherFile')}
            </Button>
          </div>
        </section>
      ) : s.step === 'file' ? (
        <FileStep
          s={s}
          send={send}
          reading={reading}
          onFile={(file) => void open(file)}
          onTemplate={() => void template()}
        />
      ) : s.step === 'columns' ? (
        <ColumnsStep s={s} send={send} />
      ) : s.step === 'values' ? (
        <ValuesStep s={s} send={send} known={known} projects={projects} people={people} />
      ) : !checked ? (
        failed ? null : (
          <div role="status" data-testid="import-checking">
            <p className="cp-lead">
              {progress
                ? t('sending', { done: f.num(progress.done), total: f.num(progress.total) })
                : t('checking')}
            </p>
            <LoadingState label={t('checking')} />
          </div>
        )
      ) : s.step === 'review' ? (
        <div aria-busy={!fresh && !failed}>
          <ReviewStep
            s={s}
            send={send}
            rows={rows}
            preview={checked.preview}
            projects={projects}
            people={people}
          />
        </div>
      ) : (
        <section data-testid="import-confirm">
          <h2 className="h2">{t('confirmTitle')}</h2>
          <p className="cp-lead">{t('confirmText')}</p>
          <dl className="cp-sum">
            {(
              [
                ['sum.insert', counts.insert],
                ['sum.update', counts.update],
                ['sum.skip', counts.skip],
                ['sum.products', counts.products.length],
              ] as const
            ).map(([key, n]) => (
              <div key={key}>
                <dd>{f.num(n)}</dd>
                <dt>{t(key)}</dt>
              </div>
            ))}
          </dl>
          {counts.errors.length > 0 ? (
            <div className="banner warn cp-note">
              <Icon name="alert" size={18} />
              <span className="cp-grow">
                {t('errorsLeft', {
                  count: counts.errors.length,
                  rows:
                    counts.errors
                      .slice(0, 10)
                      .map((r) => f.num(r.row.rowNo))
                      .join(', ') + (counts.errors.length > 10 ? '…' : ''),
                })}
              </span>
              <Button size="sm" onClick={() => go('review')}>
                {t('fixThem')}
              </Button>
            </div>
          ) : null}
        </section>
      )}

      {result || s.sheets.length === 0 ? null : (
        <div className="cp-wz-foot">
          <Button disabled={at === 0 || busy} onClick={back}>
            {t('back')}
          </Button>
          {s.step === 'confirm' ? (
            <Button
              variant="dark"
              loading={busy}
              disabled={total === 0 || !fresh}
              onClick={() => void commit()}
              data-testid="import-commit"
            >
              {t('commit', { count: total })}
            </Button>
          ) : (
            <Button variant="dark" disabled={!ready} onClick={next} data-testid="import-next">
              {t('next')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
