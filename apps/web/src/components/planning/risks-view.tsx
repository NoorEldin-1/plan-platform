'use client';

import { useMemo, useState, type FormEvent } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Icon,
  Input,
  Modal,
  Segmented,
  Textarea,
} from '@plan/ui';
import {
  createRiskAction,
  updateRiskAction,
} from '../../app/(shell)/projects/[id]/planning-actions';
import type { ChangeRequestList, Risk, RiskList, RiskStatus } from '../../lib/api/planning';
import { useFormat } from '../../lib/use-format';
import { NativeSelect } from './native-select';
import { ChangeRequests } from './change-requests';
import { heatCells } from './planning-logic';
import { usePlanningRun } from './use-planning-run';

export interface MemberOption {
  membershipId: string;
  displayName: string;
}

const ZONE_TONE = { high: 'red', med: 'amber', low: 'green' } as const;
const STATUSES: RiskStatus[] = ['open', 'mitigated', 'accepted', 'closed'];
const LEVELS = [1, 2, 3, 4, 5];

interface Draft {
  title: string;
  description: string;
  probability: number;
  impact: number;
  ownerMembershipId: string;
  response: string;
  dueDate: string;
  status: RiskStatus;
  isBlocking: boolean;
}

/** Risks (reference `/projects/:id/risks`): the 5x5 heat matrix filters the register; change requests sit below. */
export function RisksView({
  projectId,
  risks,
  members,
  currentMembershipId,
  changeRequests,
  currency,
}: {
  projectId: string;
  risks: RiskList;
  members: MemberOption[];
  currentMembershipId: string | null;
  changeRequests: ChangeRequestList | null;
  currency: string | null;
}) {
  const { busy, run, t } = usePlanningRun();
  const f = useFormat();
  const [cell, setCell] = useState<{ p: number; i: number } | null>(null);
  const [show, setShow] = useState<'open' | 'all'>('open');
  const [editing, setEditing] = useState<Risk | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canEdit = risks.canEdit && !risks.readOnly;
  const cells = useMemo(() => heatCells(risks.items), [risks.items]);
  const rows = risks.items
    .filter((r) => (show === 'all' ? true : r.status === 'open'))
    .filter((r) => !cell || (r.probability === cell.p && r.impact === cell.i))
    .sort((a, b) => b.score - a.score || a.code.localeCompare(b.code, 'en', { numeric: true }));

  function openEditor(risk: Risk | 'new') {
    setError(null);
    setEditing(risk);
    setDraft(
      risk === 'new'
        ? {
            title: '',
            description: '',
            probability: 3,
            impact: 3,
            ownerMembershipId: currentMembershipId ?? members[0]?.membershipId ?? '',
            response: '',
            dueDate: '',
            status: 'open',
            isBlocking: false,
          }
        : {
            title: risk.title,
            description: risk.description ?? '',
            probability: risk.probability,
            impact: risk.impact,
            ownerMembershipId: risk.owner.membershipId,
            response: risk.response ?? '',
            dueDate: risk.dueDate ?? '',
            status: risk.status,
            isBlocking: risk.isBlocking,
          },
    );
  }
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) =>
    setDraft((d) => (d ? { ...d, [k]: v } : d));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || !editing) return;
    if (!draft.title.trim()) return setError(t('risks.errors.titleRequired'));
    if (!draft.ownerMembershipId) return setError(t('risks.errors.ownerRequired'));
    const body = {
      title: draft.title.trim(),
      description: draft.description.trim() || null,
      probability: draft.probability,
      impact: draft.impact,
      ownerMembershipId: draft.ownerMembershipId,
      response: draft.response.trim() || null,
      dueDate: draft.dueDate || null,
      status: draft.status,
      isBlocking: draft.isBlocking,
    };
    const res =
      editing === 'new'
        ? await run(createRiskAction(projectId, body), t('risks.saved'))
        : await run(updateRiskAction(editing.id, editing.version, body), t('risks.saved'));
    if (res.ok) setEditing(null);
    else setError(res.text ?? t('errors.generic'));
  }

  return (
    <div data-testid="risks">
      <div className="page-head">
        <div>
          <h1>{t('risks.title')}</h1>
          <p className="muted">{t('risks.sub')}</p>
        </div>
        <div className="row wrap">
          {canEdit ? (
            <Button
              variant="dark"
              icon="plus"
              onClick={() => openEditor('new')}
              data-testid="new-risk"
            >
              {t('risks.new')}
            </Button>
          ) : null}
        </div>
      </div>
      {risks.readOnly ? (
        <div className="pj-override pj-ro" role="status" data-testid="readonly-banner">
          <Icon name="lock" size={16} />
          <span>
            <b>{t('readOnlyTitle')}</b> {t('readOnlyText')}
          </span>
        </div>
      ) : null}

      <div className="grid g3 mb" data-testid="risk-stats">
        <Card className="kpi">
          <span className="label">{t('risks.stats.open')}</span>
          <span className="value num">{f.num(risks.stats.open)}</span>
        </Card>
        <Card className="kpi">
          <span className="label">{t('risks.stats.blocking')}</span>
          <span className="value num">{f.num(risks.stats.blocking)}</span>
        </Card>
        <Card className="kpi">
          <span className="label">{t('risks.stats.overdue')}</span>
          <span className="value num">{f.num(risks.stats.overdue)}</span>
        </Card>
      </div>

      <div className="grid g-main mb">
        <Card>
          <div className="card-head">
            <div>
              <h2 className="h3">{t('risks.matrix')}</h2>
              <div className="sub">{t('risks.matrixSub')}</div>
            </div>
            {cell ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setCell(null)}
                data-testid="clear-cell"
              >
                {t('risks.clearFilter')}
              </Button>
            ) : null}
          </div>
          <div className="pj-matrix" role="group" aria-label={t('risks.matrix')}>
            <div className="pj-ylab">{t('risks.probability')}</div>
            <div className="pj-mgrid">
              {[5, 4, 3, 2, 1].map((p) => (
                <FragmentRow key={p} p={p}>
                  {cells
                    .filter((c) => c.probability === p)
                    .map((c) => {
                      const on = cell?.p === c.probability && cell.i === c.impact;
                      return (
                        <button
                          key={`${c.probability}-${c.impact}`}
                          type="button"
                          className={`pj-hm is-${c.zone}`}
                          aria-pressed={on}
                          data-testid={`heat-${c.probability}-${c.impact}`}
                          onClick={() => setCell(on ? null : { p: c.probability, i: c.impact })}
                        >
                          <span className="pl-sr">
                            {t('risks.cellLabel', {
                              p: c.probability,
                              i: c.impact,
                              count: c.count,
                            })}
                          </span>
                          <span className="pj-hmn" aria-hidden="true">
                            {f.num(c.score)}
                          </span>
                          {c.count ? (
                            <span className="pj-hmr" aria-hidden="true">
                              {f.num(c.count)}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                </FragmentRow>
              ))}
              <span />
              {LEVELS.map((i) => (
                <span key={i} className="pj-axis">
                  {f.num(i)}
                </span>
              ))}
            </div>
            <div className="pj-xlab">{t('risks.impact')}</div>
          </div>
        </Card>

        <Card>
          <div className="card-head">
            <h2 className="h3">{t('risks.register')}</h2>
            <Segmented
              aria-label={t('risks.show')}
              value={show}
              onChange={(v) => setShow(v as 'open' | 'all')}
              items={[
                { value: 'open', label: t('risks.showOpen') },
                { value: 'all', label: t('risks.showAll') },
              ]}
            />
          </div>
          {rows.length ? (
            <div className="table-wrap pl-table-wrap">
              <table className="table" data-testid="risk-register">
                <thead>
                  <tr>
                    <th>{t('risks.cols.risk')}</th>
                    <th>{t('risks.cols.score')}</th>
                    <th>{t('risks.cols.owner')}</th>
                    <th>{t('risks.cols.response')}</th>
                    <th>{t('risks.cols.due')}</th>
                    <th>{t('risks.cols.status')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} data-testid="risk-row" data-code={r.code}>
                      <td>
                        <span className="mono">{r.code}</span> <b>{r.title}</b>
                        {r.isBlocking ? (
                          <>
                            {' '}
                            <Badge tone="red">{t('risks.blocking')}</Badge>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <Badge tone={ZONE_TONE[r.zone]}>
                          {f.num(r.probability)} × {f.num(r.impact)} = {f.num(r.score)}
                        </Badge>
                      </td>
                      <td>{r.owner.displayName}</td>
                      <td className="pj-resp">{r.response ?? '—'}</td>
                      <td className={r.overdue ? 'pj-red' : undefined}>
                        {r.dueDate ? f.date(r.dueDate) : '—'}
                        {r.overdue ? ` · ${t('risks.overdue')}` : ''}
                      </td>
                      <td>
                        <Badge
                          tone={
                            r.status === 'open' ? 'amber' : r.status === 'closed' ? 'gray' : 'green'
                          }
                        >
                          {t(`risks.status.${r.status}`)}
                        </Badge>
                      </td>
                      <td>
                        {canEdit ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openEditor(r)}
                            data-testid="edit-risk"
                          >
                            {t('common.edit')}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              icon="shield"
              title={t('risks.emptyTitle')}
              description={t('risks.emptyText')}
            />
          )}
        </Card>
      </div>

      {changeRequests ? (
        <ChangeRequests projectId={projectId} list={changeRequests} currency={currency} />
      ) : null}

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? t('risks.new') : t('risks.edit')}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            <Button
              variant="dark"
              type="submit"
              form="risk-form"
              disabled={busy}
              data-testid="save-risk"
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        {draft ? (
          <form id="risk-form" className="stack" onSubmit={save} noValidate>
            <Field label={t('risks.fields.title')} required>
              <Input
                value={draft.title}
                maxLength={300}
                onChange={(e) => set('title', e.target.value)}
              />
            </Field>
            <Field label={t('risks.fields.description')}>
              <Textarea
                rows={2}
                value={draft.description}
                onChange={(e) => set('description', e.target.value)}
              />
            </Field>
            <div className="form-grid">
              <Field label={t('risks.probability')}>
                <NativeSelect
                  value={draft.probability}
                  onChange={(e) => set('probability', Number(e.target.value))}
                >
                  {LEVELS.map((n) => (
                    <option key={n} value={n}>
                      {f.num(n)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t('risks.impact')}>
                <NativeSelect
                  value={draft.impact}
                  onChange={(e) => set('impact', Number(e.target.value))}
                >
                  {LEVELS.map((n) => (
                    <option key={n} value={n}>
                      {f.num(n)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            <div className="form-grid">
              <Field label={t('risks.fields.owner')} required>
                <NativeSelect
                  value={draft.ownerMembershipId}
                  onChange={(e) => set('ownerMembershipId', e.target.value)}
                >
                  {members.map((m) => (
                    <option key={m.membershipId} value={m.membershipId}>
                      {m.displayName}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t('risks.fields.due')}>
                <Input
                  type="date"
                  value={draft.dueDate}
                  onChange={(e) => set('dueDate', e.target.value)}
                />
              </Field>
            </div>
            <Field label={t('risks.fields.response')}>
              <Textarea
                rows={2}
                value={draft.response}
                onChange={(e) => set('response', e.target.value)}
              />
            </Field>
            <div className="form-grid">
              <Field label={t('risks.cols.status')}>
                <NativeSelect
                  value={draft.status}
                  onChange={(e) => set('status', e.target.value as RiskStatus)}
                >
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {t(`risks.status.${s}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <label className="row gap-sm" style={{ alignSelf: 'end', minHeight: 40 }}>
                <input
                  type="checkbox"
                  checked={draft.isBlocking}
                  onChange={(e) => set('isBlocking', e.target.checked)}
                />
                {t('risks.fields.blocking')}
              </label>
            </div>
            {error ? (
              <div role="alert" className="pj-red">
                {error}
              </div>
            ) : null}
          </form>
        ) : null}
      </Modal>
    </div>
  );
}

/** One probability row of the matrix: its axis label followed by the five impact cells. */
function FragmentRow({ p, children }: { p: number; children: React.ReactNode }) {
  const f = useFormat();
  return (
    <>
      <span className="pj-axis">{f.num(p)}</span>
      {children}
    </>
  );
}
