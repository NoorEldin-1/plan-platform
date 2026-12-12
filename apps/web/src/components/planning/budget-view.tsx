'use client';

import { useLocale } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, EmptyState, Field, Icon, Input, Modal, Progress } from '@plan/ui';
import {
  createBudgetLineAction,
  deleteBudgetLineAction,
  logExpenseAction,
  updateBudgetLineAction,
  updateBudgetSettingsAction,
} from '../../app/(shell)/projects/[id]/planning-actions';
import type { Budget, BudgetLine, BudgetStatus } from '../../lib/api/planning';
import { useFormat } from '../../lib/use-format';
import { formatMoneyExact, isAmount, utilizationPercent } from './planning-logic';
import { usePlanningRun } from './use-planning-run';

const STATUS_TONE: Record<BudgetStatus, 'green' | 'amber' | 'red'> = {
  ok: 'green',
  near: 'amber',
  over: 'red',
};
const THRESHOLDS = ['0.5000', '0.7000', '0.8000', '0.9000', '1.0000'];

type Modal_ =
  { kind: 'line'; line: BudgetLine | null } | { kind: 'expense'; line: BudgetLine } | null;

/** Budget (reference `/projects/:id/budget`): planned vs actual per line, exact variance, one currency per project. */
export function BudgetView({
  projectId,
  budget,
  today,
}: {
  projectId: string;
  budget: Budget;
  today: string;
}) {
  const { busy, run, t } = usePlanningRun();
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const [modal, setModal] = useState<Modal_>(null);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const [currency, setCurrency] = useState('');
  const [error, setError] = useState<string | null>(null);

  const canEdit = budget.canEdit && !budget.readOnly;
  const cur = budget.currency;
  const money = (v: string) => formatMoneyExact(v, cur, f.intlLocale);
  const neg = (v: string) => v.startsWith('-');
  const pct = (u: string | null) => utilizationPercent(u);
  const totalPct = pct(budget.totals.utilization);

  function openLine(line: BudgetLine | null) {
    setError(null);
    setName(line ? (ar && line.nameAr ? line.nameAr : line.name) : '');
    setAmount(line ? line.planned : '');
    setModal({ kind: 'line', line });
  }
  function openExpense(line: BudgetLine) {
    setError(null);
    setAmount('');
    setNote('');
    setDate(today);
    setModal({ kind: 'expense', line });
  }

  async function saveLine(e: FormEvent) {
    e.preventDefault();
    if (modal?.kind !== 'line') return;
    if (!name.trim()) return setError(t('budget.errors.nameRequired'));
    if (!isAmount(amount) || amount.trim().startsWith('-'))
      return setError(t('budget.errors.amount'));
    const line = modal.line;
    const res = line
      ? await run(
          updateBudgetLineAction(line.id, line.version, {
            name: name.trim(),
            planned: amount.trim(),
          }),
          t('budget.saved'),
        )
      : await run(
          createBudgetLineAction(projectId, { name: name.trim(), planned: amount.trim() }),
          t('budget.saved'),
        );
    if (res.ok) setModal(null);
    else setError(res.text ?? t('errors.generic'));
  }

  async function saveExpense(e: FormEvent) {
    e.preventDefault();
    if (modal?.kind !== 'expense') return;
    if (!isAmount(amount) || Number(amount) === 0)
      return setError(t('budget.errors.expenseAmount'));
    const res = await run(
      logExpenseAction(modal.line.id, {
        amount: amount.trim(),
        note: note.trim() || null,
        incurredOn: date,
      }),
      t('budget.expenseLogged'),
    );
    if (res.ok) setModal(null);
    else setError(res.text ?? t('errors.generic'));
  }

  const remove = (line: BudgetLine) => run(deleteBudgetLineAction(line.id), t('budget.deleted'));
  const setThreshold = (v: string) =>
    run(
      updateBudgetSettingsAction(projectId, {
        alertThreshold: v,
        ...(budget.settingsVersion ? { expectedVersion: budget.settingsVersion } : {}),
      }),
      t('budget.thresholdSaved'),
    );
  async function saveCurrency(e: FormEvent) {
    e.preventDefault();
    const c = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) return setError(t('budget.errors.currency'));
    const res = await run(
      updateBudgetSettingsAction(projectId, { currency: c }),
      t('budget.currencySaved'),
    );
    if (!res.ok) setError(res.text ?? t('errors.generic'));
  }

  const thresholdValue = THRESHOLDS.includes(budget.alertThreshold)
    ? budget.alertThreshold
    : '0.8000';

  return (
    <div data-testid="budget">
      <div className="page-head">
        <div>
          <h1>{t('budget.title')}</h1>
          <p className="muted">{t('budget.sub', { currency: cur ?? '—' })}</p>
        </div>
        <div className="row wrap">
          {canEdit && cur ? (
            <Button
              variant="dark"
              icon="plus"
              onClick={() => openLine(null)}
              data-testid="new-budget-line"
            >
              {t('budget.newLine')}
            </Button>
          ) : null}
        </div>
      </div>
      {budget.readOnly ? (
        <div className="pj-override pj-ro" role="status" data-testid="readonly-banner">
          <Icon name="lock" size={16} />
          <span>
            <b>{t('readOnlyTitle')}</b> {t('readOnlyText')}
          </span>
        </div>
      ) : null}

      {!cur ? (
        <Card data-testid="budget-currency">
          <h2 className="h3">{t('budget.chooseCurrency')}</h2>
          <p className="muted">{t('budget.chooseCurrencyText')}</p>
          {canEdit ? (
            <form className="row gap-sm wrap" onSubmit={saveCurrency} noValidate>
              <Field label={t('budget.currencyCode')}>
                <Input
                  value={currency}
                  maxLength={3}
                  placeholder="USD"
                  onChange={(e) => setCurrency(e.target.value)}
                />
              </Field>
              <Button variant="dark" type="submit" disabled={busy} data-testid="save-currency">
                {t('common.save')}
              </Button>
            </form>
          ) : null}
          {error ? (
            <div role="alert" className="pj-red">
              {error}
            </div>
          ) : null}
        </Card>
      ) : (
        <>
          <div className="grid g4 mb" data-testid="budget-kpis">
            <Card className="kpi">
              <span className="label">{t('budget.planned')}</span>
              <span className="value pj-kv pl-num" data-testid="kpi-planned">
                {money(budget.totals.planned)}
              </span>
            </Card>
            <Card className="kpi">
              <span className="label">{t('budget.actual')}</span>
              <span className="value pj-kv pl-num" data-testid="kpi-actual">
                {money(budget.totals.actual)}
              </span>
            </Card>
            <Card className="kpi">
              <span className="label">{t('budget.variance')}</span>
              <span
                className={`value pj-kv pl-num${neg(budget.totals.variance) ? ' pl-neg' : ''}`}
                data-testid="kpi-variance"
              >
                {money(budget.totals.variance)}
              </span>
              <span className="muted pj-sub">
                {neg(budget.totals.variance) ? t('budget.overBudget') : t('budget.remaining')}
              </span>
            </Card>
            <Card className="kpi">
              <span className="label">{t('budget.utilization')}</span>
              <span className="value pj-kv" data-testid="kpi-utilization">
                {totalPct === null ? '—' : f.pct(totalPct / 100)}
              </span>
              <Badge tone={STATUS_TONE[budget.totals.status]} data-testid="budget-status">
                {t(`budget.status.${budget.totals.status}`)}
              </Badge>
            </Card>
          </div>

          <Card>
            <div className="card-head">
              <h2 className="h3">{t('budget.lines')}</h2>
              <label className="row gap-sm">
                <span className="muted">{t('budget.threshold')}</span>
                <select
                  className="select pj-mini"
                  value={thresholdValue}
                  disabled={!canEdit || busy}
                  onChange={(e) => void setThreshold(e.target.value)}
                  data-testid="threshold"
                  aria-label={t('budget.threshold')}
                >
                  {THRESHOLDS.map((v) => (
                    <option key={v} value={v}>
                      {f.pct(Number(v))}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {budget.lines.length ? (
              <div className="table-wrap pl-table-wrap">
                <table className="table" data-testid="budget-table">
                  <thead>
                    <tr>
                      <th>{t('budget.cols.line')}</th>
                      <th>{t('budget.planned')}</th>
                      <th>{t('budget.actual')}</th>
                      <th>{t('budget.variance')}</th>
                      <th>{t('budget.utilization')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {budget.lines.map((l) => {
                      const p = pct(l.utilization);
                      return (
                        <tr key={l.id} data-testid="budget-row" data-name={l.name}>
                          <td>
                            <b>{ar && l.nameAr ? l.nameAr : l.name}</b>
                            {l.changeRequestId ? (
                              <>
                                {' '}
                                <Badge tone="violet">{t('budget.fromChange')}</Badge>
                              </>
                            ) : null}
                          </td>
                          <td className="pl-num" data-testid="line-planned">
                            {money(l.planned)}
                          </td>
                          <td className="pl-num" data-testid="line-actual">
                            {money(l.actual)}
                          </td>
                          <td
                            className={`pl-num${neg(l.variance) ? ' pl-neg' : ''}`}
                            data-testid="line-variance"
                          >
                            {money(l.variance)}
                          </td>
                          <td>
                            <div className={`pj-budc${l.status === 'over' ? ' is-hot' : ''}`}>
                              <b>{p === null ? '—' : f.pct(p / 100)}</b>
                              <Progress
                                value={Math.min(1, (p ?? 0) / 100)}
                                label={t('budget.utilization')}
                              />
                            </div>
                          </td>
                          <td>
                            {canEdit ? (
                              <span className="pl-actions">
                                <Button
                                  size="sm"
                                  onClick={() => openExpense(l)}
                                  data-testid="log-expense"
                                >
                                  {t('budget.logExpense')}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => openLine(l)}
                                  data-testid="edit-line"
                                >
                                  {t('common.edit')}
                                </Button>
                                {l.expenseCount === 0 ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => remove(l)}
                                    data-testid="delete-line"
                                  >
                                    {t('common.delete')}
                                  </Button>
                                ) : null}
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                icon="dollar"
                title={t('budget.emptyTitle')}
                description={t('budget.emptyText')}
              />
            )}
          </Card>
        </>
      )}

      <Modal
        open={modal?.kind === 'line'}
        onClose={() => setModal(null)}
        title={modal?.kind === 'line' && modal.line ? t('budget.editLine') : t('budget.newLine')}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setModal(null)}>{t('common.cancel')}</Button>
            <Button
              variant="dark"
              type="submit"
              form="line-form"
              disabled={busy}
              data-testid="save-line"
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="line-form" className="stack" onSubmit={saveLine} noValidate>
          <Field label={t('budget.fields.name')} required>
            <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field
            label={t('budget.fields.planned', { currency: cur ?? '' })}
            hint={t('budget.fields.amountHint')}
            required
          >
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          {error ? (
            <div role="alert" className="pj-red">
              {error}
            </div>
          ) : null}
        </form>
      </Modal>

      <Modal
        open={modal?.kind === 'expense'}
        onClose={() => setModal(null)}
        title={
          modal?.kind === 'expense' ? t('budget.logExpenseFor', { name: modal.line.name }) : ''
        }
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setModal(null)}>{t('common.cancel')}</Button>
            <Button
              variant="dark"
              type="submit"
              form="expense-form"
              disabled={busy}
              data-testid="save-expense"
            >
              {t('budget.logExpense')}
            </Button>
          </>
        }
      >
        <form id="expense-form" className="stack" onSubmit={saveExpense} noValidate>
          <Field
            label={t('budget.fields.amount', { currency: cur ?? '' })}
            hint={t('budget.fields.expenseHint')}
            required
          >
            <Input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              data-testid="expense-amount"
            />
          </Field>
          <div className="form-grid">
            <Field label={t('budget.fields.date')}>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label={t('budget.fields.note')}>
              <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
          {error ? (
            <div role="alert" className="pj-red">
              {error}
            </div>
          ) : null}
        </form>
      </Modal>
    </div>
  );
}
