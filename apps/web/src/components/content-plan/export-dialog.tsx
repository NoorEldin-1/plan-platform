'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button, Field, Modal, useToast } from '@plan/ui';
import { listPostsAction } from '../../app/(shell)/studio/plan/actions';
import type { ActionResult } from '../../lib/api/org';
import type { PlanPost, PlanPostQuery } from '../../lib/api/content-plan';
import { useFormat } from '../../lib/use-format';
import { Select } from '../controls';
import {
  csvOf,
  download,
  exportTable,
  platformTable,
  xlsxOf,
  type ExportText,
} from './export-file';
import { COLUMNS, planQuery, shiftMonthKey, type Column, type PlanView } from './plan-logic';
import { attempt, usePlanErrors, useProjectName } from './use-plan';

const PAGE = 200;
async function readAll(query: PlanPostQuery): Promise<ActionResult<PlanPost[]>> {
  const all = new Map<string, PlanPost>();
  for (let page = 1; ; page++) {
    const res = await attempt(() => listPostsAction({ ...query, page, pageSize: PAGE }));
    if (!res.ok) return res;
    // By id: a post added meanwhile moves the pages and would come twice.
    for (const p of res.data.items) all.set(p.id, p);
    if (page * PAGE >= res.data.total || res.data.items.length === 0)
      return { ok: true, data: [...all.values()] };
  }
}

export function ExportDialog({
  view,
  total,
  columns,
  onClose,
}: {
  view: PlanView;
  total: number;
  columns: readonly Column[];
  onClose: () => void;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const toast = useToast();
  const errors = usePlanErrors();
  const projectName = useProjectName();
  const [what, setWhat] = useState('shown');
  const [from, setFrom] = useState(view.month);
  const [to, setTo] = useState(view.month);
  const [which, setWhich] = useState('all');
  const [kind, setKind] = useState('xlsx');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const month = (m: string) => f.date(`${m}-01`, { month: 'long', year: 'numeric' });
  const months = Array.from({ length: 37 }, (_, i) => shiftMonthKey(view.month, i - 24)).map(
    (value) => ({ value, label: month(value) }),
  );

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const queries: PlanPostQuery[] = [];
      if (what === 'shown') queries.push(planQuery(view));
      else if (what === 'month') queries.push({ month: view.month, scope: view.scope });
      else
        for (let m = from <= to ? from : to; m <= (from <= to ? to : from); m = shiftMonthKey(m, 1))
          queries.push({ month: m, scope: view.scope });
      const posts: PlanPost[] = [];
      for (const q of queries) {
        const res = await readAll(q);
        if (!res.ok) return errors.fail(res.error);
        posts.push(...res.data);
      }
      if (posts.length === 0) return toast(t('exporting.nothing'), { tone: 'amber', icon: 'info' });
      const text: ExportText = {
        column: (c) => t(`columns.${c}`),
        type: (v) => t(`type.${v}`),
        status: (v) => t(`status.${v}`),
        project: projectName,
        product: t('panel.product'),
        platform: t('exporting.platform'),
        ownCaption: t('exporting.ownCaption'),
        link: t('panel.postLink'),
        planSheet: t('tabs.plan'),
        platformSheet: t('columns.channels'),
      };
      const table = exportTable(posts, which === 'all' ? COLUMNS : columns, text);
      const first = what === 'range' ? [from, to].sort().join('_') : view.month;
      const name = `content-plan-${what === 'shown' && view.late ? 'late' : first}`;
      if (kind === 'csv') {
        download(new Blob([csvOf(table)], { type: 'text/csv;charset=utf-8' }), `${name}.csv`);
      } else {
        const platforms = platformTable(posts, text);
        const sheets = [{ name: text.planSheet, table }];
        if (platforms.rows.length) sheets.push({ name: text.platformSheet, table: platforms });
        download(await xlsxOf(sheets, ar), `${name}.xlsx`);
      }
      toast(t('exporting.done', { count: posts.length }), { tone: 'green', icon: 'check' });
      onClose();
    } catch {
      toast(t('exporting.failed'), { tone: 'red', icon: 'alert' });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => !running.current && onClose()}
      title={t('exporting.title')}
      closeLabel={t('close')}
      width="520px"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button variant="dark" loading={busy} onClick={() => void run()} data-testid="export-go">
            {t('exporting.go')}
          </Button>
        </>
      }
    >
      <div className="cp-form">
        <Field label={t('exporting.what')}>
          <Select
            value={what}
            testId="export-what"
            onChange={setWhat}
            options={[
              { value: 'shown', label: t('exporting.shown', { count: total }) },
              { value: 'month', label: t('exporting.month', { month: month(view.month) }) },
              { value: 'range', label: t('exporting.range') },
            ]}
          />
        </Field>
        {what === 'range' ? (
          <div className="cp-two">
            <Field label={t('exporting.from')}>
              <Select value={from} options={months} onChange={setFrom} />
            </Field>
            <Field label={t('exporting.to')}>
              <Select value={to} options={months} onChange={setTo} />
            </Field>
          </div>
        ) : null}
        <Field label={t('columnsMenu')}>
          <Select
            value={which}
            onChange={setWhich}
            options={[
              { value: 'all', label: t('exporting.allColumns') },
              { value: 'visible', label: t('exporting.visibleColumns') },
            ]}
          />
        </Field>
        <Field label={t('exporting.kind')}>
          <Select
            value={kind}
            testId="export-kind"
            onChange={setKind}
            options={[
              { value: 'xlsx', label: 'Excel' },
              { value: 'csv', label: 'CSV' },
            ]}
          />
        </Field>
        <p className="muted">{t('exporting.again')}</p>
      </div>
    </Modal>
  );
}
