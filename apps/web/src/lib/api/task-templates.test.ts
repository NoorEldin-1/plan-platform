import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpTaskTemplatesApi } from './task-templates';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpTaskTemplatesApi', () => {
  it('lists the templates of a project', async () => {
    const { t, request } = transport(200, { items: [{ id: 'a' }] });
    const items = await createHttpTaskTemplatesApi(t).listTemplates('p/1');
    expect(items).toEqual([{ id: 'a' }]);
    expect(request).toHaveBeenCalledWith('GET', '/projects/p%2F1/task-templates', undefined);
  });

  it('sends the expected version on update and delete', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpTaskTemplatesApi(t);
    await api.updateTemplate('t1', { expectedVersion: 2, name: 'x' });
    expect(request).toHaveBeenCalledWith('PATCH', '/task-templates/t1', {
      expectedVersion: 2,
      name: 'x',
    });
    await api.deleteTemplate('t1', 3);
    expect(request).toHaveBeenCalledWith(
      'DELETE',
      '/task-templates/t1?expectedVersion=3',
      undefined,
    );
  });

  it('creates a task from a template and reads the occurrences', async () => {
    const { t, request } = transport(200, { items: [] });
    const api = createHttpTaskTemplatesApi(t);
    await api.createTaskFromTemplate('t1', { title: 'Hi' });
    expect(request).toHaveBeenCalledWith('POST', '/task-templates/t1/tasks', { title: 'Hi' });
    await api.listOccurrences('t1');
    expect(request).toHaveBeenCalledWith('GET', '/task-templates/t1/occurrences', undefined);
  });

  it('turns an error body into OrgApiError', async () => {
    const { t } = transport(409, { error: { code: 'TASK_TEMPLATE_NAME_TAKEN', message: 'taken' } });
    const e = await createHttpTaskTemplatesApi(t)
      .createTemplate('p1', { name: 'x', blueprint: { title: 'x' } })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OrgApiError);
    expect((e as OrgApiError).code).toBe('TASK_TEMPLATE_NAME_TAKEN');
  });
});
