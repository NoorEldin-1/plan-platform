import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { BudgetDto, ExpenseDto } from './budgets.service.js';
import { BudgetsService } from './budgets.service.js';

// Task 2.6: the project budget (exact decimals) against the real module stack and PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, archive, audit } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');

/** A project without budget and currency (the budget currency is then chosen in the budget settings). */
const bare = () => mkProject({ budget: undefined, currency: undefined });

async function addLine(projectId: string, name: string, planned: string): Promise<BudgetDto> {
  const res = await pm().post<BudgetDto>(`projects/${projectId}/budget/lines`, { name, planned });
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function spend(lineId: string, amount: string, over: Record<string, unknown> = {}) {
  return pm().post<BudgetDto>(`budget/lines/${lineId}/expenses`, { amount, ...over });
}

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['GET', `projects/${uuid0}/budget`],
    ['PUT', `projects/${uuid0}/budget/settings`],
    ['POST', `projects/${uuid0}/budget/lines`],
    ['PATCH', `budget/lines/${uuid0}`],
    ['DELETE', `budget/lines/${uuid0}`],
    ['POST', `budget/lines/${uuid0}/expenses`],
    ['GET', `budget/lines/${uuid0}/expenses`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('projects/nope/budget'), 400, 'INVALID_ID');
    await expectErr(await o.patch('budget/lines/nope', { expectedVersion: 1 }), 400, 'INVALID_ID');
    await expectErr(await o.delete('budget/lines/nope'), 400, 'INVALID_ID');
    await expectErr(await o.get('budget/lines/nope/expenses'), 400, 'INVALID_ID');
    await expectErr(await o.get(`projects/${uuid0}/budget`), 404, 'NOT_FOUND');
    await expectErr(
      await o.patch(`budget/lines/${uuid0}`, { expectedVersion: 1, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    await expectErr(await o.delete(`budget/lines/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await o.post(`budget/lines/${uuid0}/expenses`, { amount: '1.00' }),
      404,
      'NOT_FOUND',
    );
    await expectErr(await o.get(`budget/lines/${uuid0}/expenses`), 404, 'NOT_FOUND');
  });

  it('only budget managers change the budget; report readers (executive) read it; others get 403', async () => {
    const p = await mkProject({
      members: [
        { membershipId: h.fx.orgA.memberships.employee.id, role: 'contributor' },
        { membershipId: h.fx.orgA.memberships.team_lead.id, role: 'reviewer' },
        { membershipId: h.fx.orgA.memberships.executive.id, role: 'viewer' },
      ],
    });
    const created = await addLine(p.id, 'Design', '100.00');
    const lineId = created.lines[0]!.id;
    // read: manager and executive
    expect((await as('executive').get(`projects/${p.id}/budget`)).status).toBe(200);
    expect((await as('executive').get(`budget/lines/${lineId}/expenses`)).status).toBe(200);
    const view = await as('executive').get<BudgetDto>(`projects/${p.id}/budget`);
    expect(view.body.canEdit).toBe(false);
    for (const who of ['executive', 'employee', 'team_lead']) {
      const api = as(who);
      expectForbidden(
        await api.post(`projects/${p.id}/budget/lines`, { name: 'x', planned: '1.00' }),
      );
      expectForbidden(await api.put(`projects/${p.id}/budget/settings`, { alertThreshold: '0.5' }));
      expectForbidden(await api.patch(`budget/lines/${lineId}`, { expectedVersion: 1, name: 'x' }));
      expectForbidden(await api.delete(`budget/lines/${lineId}`));
      expectForbidden(await api.post(`budget/lines/${lineId}/expenses`, { amount: '1.00' }));
    }
    for (const who of ['employee', 'team_lead']) {
      expectForbidden(await as(who).get(`projects/${p.id}/budget`));
      expectForbidden(await as(who).get(`budget/lines/${lineId}/expenses`));
    }
  });
});

describe('currency per project', () => {
  it('uses the project currency and creates the settings on the first line', async () => {
    const p = await mkProject({ currency: 'EGP', budget: '5000.00' });
    const empty = await pm().get<BudgetDto>(`projects/${p.id}/budget`);
    expect(empty.body).toMatchObject({
      currency: 'EGP',
      alertThreshold: '0.8000',
      projectBudget: '5000.00',
      lines: [],
      settingsVersion: null,
      canEdit: true,
      readOnly: false,
      totals: {
        planned: '0.00',
        actual: '0.00',
        variance: '0.00',
        utilization: null,
        status: 'ok',
      },
    });
    const after = await addLine(p.id, 'Design', '100.00');
    expect(after.currency).toBe('EGP');
    expect(after.settingsVersion).toBe(1);
  });

  it('needs a currency before lines when the project has none, and then fixes it', async () => {
    const p = await bare();
    const e = await expectErr(
      await pm().post(`projects/${p.id}/budget/lines`, { name: 'x', planned: '1.00' }),
      422,
      'BUDGET_CURRENCY_REQUIRED',
    );
    expect(e.details).toMatchObject({ field: 'currency' });
    const set = await pm().put<BudgetDto>(`projects/${p.id}/budget/settings`, { currency: 'usd' });
    expect(set.status, set.text).toBe(200);
    expect(set.body.currency).toBe('USD');
    // may still change before the first line
    const changed = await pm().put<BudgetDto>(`projects/${p.id}/budget/settings`, {
      currency: 'EUR',
      expectedVersion: 1,
    });
    expect(changed.body.currency).toBe('EUR');
    await addLine(p.id, 'Hosting', '10.00');
    await expectErr(
      await pm().put(`projects/${p.id}/budget/settings`, { currency: 'GBP', expectedVersion: 2 }),
      409,
      'BUDGET_CURRENCY_LOCKED',
    );
    // same currency again is fine
    const same = await pm().put(`projects/${p.id}/budget/settings`, {
      currency: 'EUR',
      expectedVersion: 2,
    });
    expect(same.status, same.text).toBe(200);
  });

  it('refuses a currency that differs from the project currency (422) and bad codes', async () => {
    const p = await mkProject({ currency: 'EGP', budget: '10.00' });
    await expectErr(
      await pm().put(`projects/${p.id}/budget/settings`, { currency: 'USD' }),
      422,
      'BUDGET_CURRENCY_MISMATCH',
    );
    for (const currency of ['US', 'USDD', '123', 'u$d']) {
      await expectErr(
        await pm().put(`projects/${p.id}/budget/settings`, { currency }),
        422,
        'VALIDATION_FAILED',
      );
    }
    expect((await pm().put(`projects/${p.id}/budget/settings`, { currency: 'EGP' })).status).toBe(
      200,
    );
  });

  it('stale settings versions are 409, a missing one is 422 once there are settings', async () => {
    const p = await mkProject();
    await addLine(p.id, 'x', '1.00');
    const missing = await expectErr(
      await pm().put(`projects/${p.id}/budget/settings`, { alertThreshold: '0.5' }),
      422,
      'VALIDATION_FAILED',
    );
    expect(Object.keys(missing.details?.fields as object)).toEqual(['expectedVersion']);
    expect(
      (
        await pm().put(`projects/${p.id}/budget/settings`, {
          expectedVersion: 1,
          alertThreshold: '0.5',
        })
      ).status,
    ).toBe(200);
    await expectErr(
      await pm().put(`projects/${p.id}/budget/settings`, {
        expectedVersion: 1,
        alertThreshold: '0.6',
      }),
      409,
      'STALE_VERSION',
    );
  });
});

describe('exact amounts', () => {
  it('0.10 + 0.20 is exactly 0.30 for planned, actual and variance', async () => {
    const p = await mkProject();
    await addLine(p.id, 'a', '0.10');
    const two = await addLine(p.id, 'b', '0.20');
    expect(two.totals.planned).toBe('0.30');
    const lineA = two.lines[0]!;
    const lineB = two.lines[1]!;
    await spend(lineA.id, '0.10');
    const res = await spend(lineB.id, '0.20');
    expect(res.status, res.text).toBe(201);
    expect(res.body.totals).toMatchObject({
      planned: '0.30',
      actual: '0.30',
      variance: '0.00',
      utilization: '1.0000',
      status: 'near',
    });
  });

  it('sums a hundred ten-cent expenses to exactly 10.00', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'many', '10.00');
    const id = b.lines[0]!.id;
    // sequential, so each is its own transaction
    for (let i = 0; i < 100; i++) expect((await spend(id, '0.10')).status).toBe(201);
    const view = await pm().get<BudgetDto>(`projects/${p.id}/budget`);
    expect(view.body.lines[0]).toMatchObject({
      actual: '10.00',
      variance: '0.00',
      expenseCount: 100,
    });
    expect(view.body.totals.actual).toBe('10.00');
  }, 120_000);

  it('twenty concurrent expenses add up exactly', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'parallel', '100.00');
    const id = b.lines[0]!.id;
    const res = await Promise.all(Array.from({ length: 20 }, () => spend(id, '0.10')));
    for (const r of res) expect(r.status, r.text).toBe(201);
    const view = await pm().get<BudgetDto>(`projects/${p.id}/budget`);
    expect(view.body.lines[0]?.actual).toBe('2.00');
  });

  it('keeps cents on large amounts and reports negative variance over budget', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'big', '9999999999999999.99');
    const id = b.lines[0]!.id;
    expect(b.lines[0]?.planned).toBe('9999999999999999.99');
    const r = await spend(id, '9999999999999999.99');
    expect(r.body.lines[0]).toMatchObject({ variance: '0.00', status: 'near' });
    const over = await spend(id, '0.01');
    expect(over.body.lines[0]).toMatchObject({
      actual: '10000000000000000.00',
      variance: '-0.01',
      status: 'over',
    });
  });

  it('rejects floats, extra decimals, exponents, numbers and negative planned amounts (422)', async () => {
    const p = await mkProject();
    for (const planned of [
      '1.005',
      '1e3',
      '1,000',
      '',
      ' ',
      '-1.00',
      12.5,
      null,
      '12345678901234567',
      '.5',
    ]) {
      await expectErr(
        await pm().post(`projects/${p.id}/budget/lines`, { name: 'x', planned }),
        422,
        'VALIDATION_FAILED',
      );
    }
    const b = await addLine(p.id, 'ok', '1.00');
    const id = b.lines[0]!.id;
    for (const amount of ['0', '0.00', '-0.00', '0.001', 5, 'abc', '', null]) {
      await expectErr(
        await pm().post(`budget/lines/${id}/expenses`, { amount }),
        422,
        'VALIDATION_FAILED',
      );
    }
    await expectErr(
      await pm().post(`budget/lines/${id}/expenses`, { amount: '1.00', incurredOn: '2027-02-30' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await pm().post(`budget/lines/${id}/expenses`, { amount: '1.00', extra: 1 }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await pm().patch(`budget/lines/${id}`, { expectedVersion: 1, planned: '-5.00' }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('accepts corrections as negative expenses', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'fix', '50.00');
    const id = b.lines[0]!.id;
    await spend(id, '30.00');
    const corrected = await spend(id, '-10.50', { note: 'refund' });
    expect(corrected.body.lines[0]?.actual).toBe('19.50');
    const list = await pm().get<{ items: ExpenseDto[] }>(`budget/lines/${id}/expenses`);
    expect(list.body.items.map((e) => e.amount).sort()).toEqual(['-10.50', '30.00']);
    expect(list.body.items.find((e) => e.note === 'refund')).toBeTruthy();
  });
});

describe('variance, utilization and alerts', () => {
  it('computes per-line and total figures and the alert threshold', async () => {
    const p = await mkProject();
    await addLine(p.id, 'dev', '1000.00');
    const b = await addLine(p.id, 'ops', '500.00');
    const [dev, ops] = b.lines;
    await spend(dev!.id, '799.99');
    let view = (await spend(ops!.id, '100.00')).body;
    expect(view.lines[0]).toMatchObject({
      planned: '1000.00',
      actual: '799.99',
      variance: '200.01',
      utilization: '0.8000',
      status: 'ok',
    });
    expect(view.lines[1]).toMatchObject({
      planned: '500.00',
      actual: '100.00',
      variance: '400.00',
      utilization: '0.2000',
      status: 'ok',
    });
    expect(view.totals).toMatchObject({
      planned: '1500.00',
      actual: '899.99',
      variance: '600.01',
      status: 'ok',
    });
    view = (await spend(dev!.id, '0.01')).body;
    expect(view.lines[0]?.status).toBe('near');
    const set = await pm().put<BudgetDto>(`projects/${p.id}/budget/settings`, {
      alertThreshold: '0.5',
      expectedVersion: view.settingsVersion,
    });
    expect(set.body.alertThreshold).toBe('0.5000');
    expect(set.body.totals.status).toBe('near'); // 899.99+0.01 of 1500 is 60%, past the 50% threshold
  });

  it('flags the whole budget near, then over', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'only', '200.00');
    const id = b.lines[0]!.id;
    expect((await spend(id, '160.00')).body.totals.status).toBe('near');
    expect((await spend(id, '40.00')).body.totals.status).toBe('near');
    expect((await spend(id, '0.01')).body.totals).toMatchObject({
      status: 'over',
      variance: '-0.01',
    });
  });

  it('validates the threshold (0 < t <= 1)', async () => {
    const p = await mkProject();
    for (const alertThreshold of ['0', '1.5', '-0.2', 'high', '0.80001', 0.8]) {
      await expectErr(
        await pm().put(`projects/${p.id}/budget/settings`, { alertThreshold }),
        422,
        'VALIDATION_FAILED',
      );
    }
    expect(
      (await pm().put<BudgetDto>(`projects/${p.id}/budget/settings`, { alertThreshold: '1' })).body
        .alertThreshold,
    ).toBe('1.0000');
  });
});

describe('lines', () => {
  it('updates, concurrency-checks and deletes lines; a line with expenses stays', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'Old', '10.00');
    const line = b.lines[0]!;
    const up = await pm().patch<BudgetDto>(`budget/lines/${line.id}`, {
      expectedVersion: 1,
      name: 'New',
      nameAr: 'جديد',
      planned: '12.34',
    });
    expect(up.status, up.text).toBe(200);
    expect(up.body.lines[0]).toMatchObject({
      name: 'New',
      nameAr: 'جديد',
      planned: '12.34',
      version: 2,
    });
    await expectErr(
      await pm().patch(`budget/lines/${line.id}`, { expectedVersion: 1, name: 'x' }),
      409,
      'STALE_VERSION',
    );
    await spend(line.id, '1.00');
    await expectErr(await pm().delete(`budget/lines/${line.id}`), 409, 'BUDGET_LINE_HAS_EXPENSES');
    const empty = await addLine(p.id, 'Empty', '1.00');
    const del = await pm().delete<BudgetDto>(`budget/lines/${empty.lines[1]!.id}`);
    expect(del.status, del.text).toBe(200);
    expect(del.body.lines.map((l) => l.name)).toEqual(['New']);
    expect((await audit(A(), 'budget.line.delete')).length).toBeGreaterThan(0);
  });

  it('keeps lines in creation order and audits every change', async () => {
    const p = await mkProject();
    for (const n of ['one', 'two', 'three']) await addLine(p.id, n, '1.00');
    const view = await pm().get<BudgetDto>(`projects/${p.id}/budget`);
    expect(view.body.lines.map((l) => l.name)).toEqual(['one', 'two', 'three']);
    const log = await audit(A(), 'budget.line.create');
    expect(
      log.filter((r) => (r.summary as { projectId?: string }).projectId === p.id),
    ).toHaveLength(3);
    const upd = await pm().patch(`budget/lines/${view.body.lines[0]!.id}`, {
      expectedVersion: 1,
      planned: '2.50',
    });
    expect(upd.status).toBe(200);
    const planned = (await audit(A(), 'budget.line.update')).find(
      (r) => r.resourceId === view.body.lines[0]!.id,
    );
    expect(planned?.summary).toMatchObject({ planned: { before: '1.00', after: '2.50' } });
  });
});

describe('archived projects are read-only', () => {
  it('refuses every change (409) and the database does too', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'frozen', '10.00');
    const id = b.lines[0]!.id;
    await spend(id, '1.00');
    await archive(p.id);
    await expectErr(
      await pm().post(`projects/${p.id}/budget/lines`, { name: 'x', planned: '1.00' }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await pm().put(`projects/${p.id}/budget/settings`, { alertThreshold: '0.5' }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await pm().patch(`budget/lines/${id}`, { expectedVersion: 1, planned: '2.00' }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(await pm().delete(`budget/lines/${id}`), 409, 'PROJECT_ARCHIVED');
    await expectErr(await spend(id, '1.00'), 409, 'PROJECT_ARCHIVED');
    const view = await pm().get<BudgetDto>(`projects/${p.id}/budget`);
    expect(view.body).toMatchObject({ readOnly: true, canEdit: false });
    for (const sql of [
      withSystem((tx) => tx.budgetLine.update({ where: { id }, data: { name: 'sneaky' } }), {
        db: h.systemDb,
        context: { orgId: A() },
      }),
      withSystem(
        (tx) =>
          tx.budgetExpense.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              lineId: id,
              amount: 1,
              createdByMembershipId: h.fx.orgA.memberships.owner.id,
            },
          }),
        { db: h.systemDb, context: { orgId: A() } },
      ),
    ]) {
      await expect(sql).rejects.toThrow(/archived/);
    }
  });
});

describe('database rules', () => {
  it('rejects negative planned amounts, zero expenses and bad thresholds directly', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'db', '1.00');
    const id = b.lines[0]!.id;
    const ctx = { db: h.systemDb, context: { orgId: A() } };
    await expect(
      withSystem((tx) => tx.budgetLine.update({ where: { id }, data: { planned: -1 } }), ctx),
    ).rejects.toThrow();
    await expect(
      withSystem(
        (tx) =>
          tx.budgetExpense.create({
            data: {
              organizationId: A(),
              projectId: p.id,
              lineId: id,
              amount: 0,
              createdByMembershipId: h.fx.orgA.memberships.owner.id,
            },
          }),
        ctx,
      ),
    ).rejects.toThrow();
    await expect(
      withSystem(
        (tx) =>
          tx.projectBudgetSettings.updateMany({
            where: { projectId: p.id },
            data: { alertThreshold: 2 },
          }),
        ctx,
      ),
    ).rejects.toThrow();
  });

  it('the expense ledger is append-only for the application role', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'ledger', '1.00');
    await spend(b.lines[0]!.id, '0.50');
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) => tx.budgetExpense.updateMany({ where: { projectId: p.id }, data: { amount: 1 } }),
        { db: h.db },
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(
        A(),
        h.fx.orgA.users.owner.id,
        (tx) => tx.budgetExpense.deleteMany({ where: { projectId: p.id } }),
        { db: h.db },
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('dashboard read model', () => {
  it('summarises exact figures per project and aggregates per currency, never across currencies', async () => {
    const egp1 = await mkProject({ currency: 'EGP', budget: '1.00' });
    const egp2 = await mkProject({ currency: 'EGP', budget: '1.00' });
    const usd = await mkProject({ currency: 'USD', budget: '1.00' });
    const none = await bare();
    const l1 = (await addLine(egp1.id, 'l', '0.10')).lines[0]!;
    const l2 = (await addLine(egp2.id, 'l', '0.20')).lines[0]!;
    const l3 = (await addLine(usd.id, 'l', '100.00')).lines[0]!;
    await spend(l1.id, '0.10');
    await spend(l2.id, '0.05');
    await spend(l3.id, '50.00');
    const svc = h.app.get(BudgetsService, { strict: false });
    const rows = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => svc.summaryForProjects(tx, A(), [egp1.id, egp2.id, usd.id, none.id]),
      { db: h.db },
    );
    expect(rows).toHaveLength(3); // the project without a budget currency has no row
    const by = new Map(rows.map((r) => [r.projectId, r]));
    expect(by.get(egp1.id)).toMatchObject({
      currency: 'EGP',
      planned: '0.10',
      actual: '0.10',
      variance: '0.00',
      status: 'near',
      overThreshold: true,
    });
    expect(by.get(egp2.id)).toMatchObject({
      planned: '0.20',
      actual: '0.05',
      variance: '0.15',
      status: 'ok',
      overThreshold: false,
    });
    expect(svc.aggregate(rows.filter((r) => r.currency === 'EGP'))).toEqual([
      { currency: 'EGP', planned: '0.30', actual: '0.15', variance: '0.15', projects: 2 },
    ]);
    expect(
      svc
        .aggregate(rows)
        .map((t) => t.currency)
        .filter((c, i, a) => a.indexOf(c) === i),
    ).toEqual(['EGP', 'USD']);
    expect(
      await withTenant(A(), h.fx.orgA.users.owner.id, (tx) => svc.summaryForProjects(tx, A(), []), {
        db: h.db,
      }),
    ).toEqual([]);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bOwner = h.api.as(orgB.users.owner, orgB.id);
    const bp = await mkProject({}, orgB);
    const bl = await bOwner.post<BudgetDto>(`projects/${bp.id}/budget/lines`, {
      name: 'x',
      planned: '1.00',
    });
    expect(bl.status, bl.text).toBe(201);
    const lineId = bl.body.lines[0]!.id;
    resources = [
      { name: 'budget', orgId: orgB.id, path: `projects/${bp.id}/budget` },
      {
        name: 'settings',
        orgId: orgB.id,
        path: `projects/${bp.id}/budget/settings`,
        method: 'PUT',
        body: { alertThreshold: '0.5' },
      },
      {
        name: 'line create',
        orgId: orgB.id,
        path: `projects/${bp.id}/budget/lines`,
        method: 'POST',
        body: { name: 'x', planned: '1.00' },
      },
      {
        name: 'line update',
        orgId: orgB.id,
        path: `budget/lines/${lineId}`,
        method: 'PATCH',
        body: { expectedVersion: 1, name: 'y' },
      },
      { name: 'line delete', orgId: orgB.id, path: `budget/lines/${lineId}`, method: 'DELETE' },
      {
        name: 'expense create',
        orgId: orgB.id,
        path: `budget/lines/${lineId}/expenses`,
        method: 'POST',
        body: { amount: '1.00' },
      },
      { name: 'expenses', orgId: orgB.id, path: `budget/lines/${lineId}/expenses` },
    ];
  });

  it('org A actors can neither see nor change org B budgets', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    const readers = [{ name: 'pmA', user: h.fx.orgA.users.project_manager, orgId: A() }];
    const reads = resources.filter((r) => (r.method ?? 'GET') === 'GET');
    let n = 0;
    for (const c of [
      ...crossTenantMatrix(resources, owners),
      ...crossTenantMatrix(reads, readers),
    ]) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe((resources.length + reads.length) * 2);
  });

  it('row level security hides lines, expenses and settings from another tenant', async () => {
    const p = await mkProject();
    const b = await addLine(p.id, 'secret', '5.00');
    await spend(b.lines[0]!.id, '1.00');
    const ctx = { db: h.db };
    const asB = (fn: Parameters<typeof withTenant>[2]) =>
      withTenant(h.fx.orgB.id, h.fx.orgB.users.owner.id, fn, ctx);
    expect(await asB((tx) => tx.budgetLine.findMany({ where: { projectId: p.id } }))).toEqual([]);
    expect(await asB((tx) => tx.budgetExpense.findMany({ where: { projectId: p.id } }))).toEqual(
      [],
    );
    expect(
      await asB((tx) => tx.projectBudgetSettings.findMany({ where: { projectId: p.id } })),
    ).toEqual([]);
  });
});
