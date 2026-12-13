import { describe, expect, it, vi } from 'vitest';
import { createHttpCapacityApi } from './capacity';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpCapacityApi', () => {
  it('addresses workload, schedules and holidays with encoded ids and the version', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpCapacityApi(t);
    await api.workload({ from: '2027-01-04', to: '2027-01-10', departmentId: 'd1' });
    expect(request).toHaveBeenCalledWith(
      'GET',
      '/capacity/workload?from=2027-01-04&to=2027-01-10&departmentId=d1',
      undefined,
    );
    await api.workload();
    expect(request).toHaveBeenCalledWith('GET', '/capacity/workload', undefined);
    await api.makeDefault('s/1', 3);
    expect(request).toHaveBeenCalledWith('PATCH', '/capacity/schedules/s%2F1', {
      expectedVersion: 3,
      isDefault: true,
    });
    await api.deleteSchedule('s1');
    expect(request).toHaveBeenCalledWith('DELETE', '/capacity/schedules/s1', undefined);
    await api.createHoliday({ date: '2027-01-06', name: 'H' });
    expect(request).toHaveBeenCalledWith('POST', '/capacity/holidays', {
      date: '2027-01-06',
      name: 'H',
    });
    await api.listHolidays({ from: '2027-01-01' });
    expect(request).toHaveBeenCalledWith('GET', '/capacity/holidays?from=2027-01-01', undefined);
    await api.deleteHoliday('h/1');
    expect(request).toHaveBeenCalledWith('DELETE', '/capacity/holidays/h%2F1', undefined);
  });

  it('addresses assignments, leave and allocations', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpCapacityApi(t);
    await api.requestLeave({ startDate: '2027-01-05', endDate: '2027-01-06', kind: 'annual' });
    expect(request).toHaveBeenCalledWith('POST', '/capacity/leave/request', {
      startDate: '2027-01-05',
      endDate: '2027-01-06',
      kind: 'annual',
    });
    await api.decideLeave('l/1', 'reject', 'busy');
    expect(request).toHaveBeenCalledWith('POST', '/capacity/leave/l%2F1/decision', {
      decision: 'reject',
      reason: 'busy',
    });
    await api.decideLeave('l1', 'approve');
    expect(request).toHaveBeenCalledWith('POST', '/capacity/leave/l1/decision', {
      decision: 'approve',
    });
    await api.cancelLeave('l1', 4);
    expect(request).toHaveBeenCalledWith('POST', '/capacity/leave/l1/cancel', {
      expectedVersion: 4,
    });
    await api.listLeave({ status: 'pending' });
    expect(request).toHaveBeenCalledWith('GET', '/capacity/leave?status=pending', undefined);
    await api.createAllocation({
      membershipId: 'm',
      projectId: 'p',
      startDate: '2027-01-04',
      endDate: '2027-01-10',
      unit: 'percent',
      amount: 50,
    });
    expect(request).toHaveBeenCalledWith(
      'POST',
      '/capacity/allocations',
      expect.objectContaining({ unit: 'percent' }),
    );
    await api.deleteAllocation('a/1');
    expect(request).toHaveBeenCalledWith('DELETE', '/capacity/allocations/a%2F1', undefined);
    await api.createAssignment({ membershipId: 'm', scheduleId: 's', effectiveFrom: '2027-01-01' });
    expect(request).toHaveBeenCalledWith('POST', '/capacity/assignments', expect.anything());
    await api.deleteAssignment('x');
    expect(request).toHaveBeenCalledWith('DELETE', '/capacity/assignments/x', undefined);
  });

  it('turns API errors into OrgApiError with the stable code', async () => {
    const { t } = transport(409, { error: { code: 'SCHEDULE_IN_USE', message: 'x' } });
    const p = createHttpCapacityApi(t).deleteSchedule('s');
    await expect(p).rejects.toMatchObject({ status: 409, code: 'SCHEDULE_IN_USE' });
    await expect(createHttpCapacityApi(t).deleteSchedule('s')).rejects.toBeInstanceOf(OrgApiError);
  });
});
