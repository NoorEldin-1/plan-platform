import { describe, expect, it, vi } from 'vitest';
import { askBody, createHttpAiApi } from './ai';
import { OrgApiError } from './org';

const P = '0f8fad5b-d9cb-469f-a165-70867728950e';

function transport(status = 200, body: unknown = {}) {
  const request = vi.fn().mockResolvedValue({ status, body });
  return { request };
}

describe('AI api client', () => {
  it('sends only the fields each use-case accepts', () => {
    expect(askBody({ capability: 'planning', projectId: P, prompt: ' Plan ', notes: 'x' })).toEqual(
      {
        projectId: P,
        prompt: 'Plan',
      },
    );
    expect(askBody({ capability: 'decomposition', taskId: P, prompt: '  ' })).toEqual({
      taskId: P,
    });
    expect(askBody({ capability: 'summary', notes: 'Notes', prompt: 'ignored' })).toEqual({
      notes: 'Notes',
    });
    expect(askBody({ capability: 'knowledge', prompt: 'Why?' })).toEqual({ question: 'Why?' });
    expect(askBody({ capability: 'content_draft', brandId: P, prompt: 'Post' })).toEqual({
      brandId: P,
      prompt: 'Post',
    });
  });

  it('posts to the use-case route and applies the exact reviewed proposal', async () => {
    const t = transport();
    const api = createHttpAiApi(t);
    await api.ask({ capability: 'report_query', prompt: 'Hours?' });
    expect(t.request).toHaveBeenCalledWith('POST', '/ai/assist/report-query', {
      question: 'Hours?',
    });
    await api.apply({ id: P, payload: { a: 1 }, payloadHash: 'f'.repeat(64) });
    expect(t.request).toHaveBeenLastCalledWith('POST', `/ai/proposals/${P}/apply`, {
      payloadHash: 'f'.repeat(64),
      payload: { a: 1 },
    });
    await expect(api.reject('nope')).rejects.toThrow('invalid id');
  });

  it('lists the proposals still waiting for a decision', async () => {
    const t = transport(200, [{ id: P }]);
    expect(await createHttpAiApi(t).pending()).toEqual([{ id: P }]);
    expect(t.request).toHaveBeenCalledWith('GET', '/ai/proposals');
  });

  it('maps errors to OrgApiError with the API code', async () => {
    const api = createHttpAiApi(
      transport(503, { error: { code: 'AI_UNAVAILABLE', message: 'down' } }),
    );
    await expect(api.ask({ capability: 'knowledge', prompt: 'x' })).rejects.toEqual(
      expect.objectContaining({ status: 503, code: 'AI_UNAVAILABLE' }),
    );
    await expect(api.ask({ capability: 'knowledge', prompt: 'x' })).rejects.toBeInstanceOf(
      OrgApiError,
    );
  });

  it('lists pick options', async () => {
    const api = createHttpAiApi(
      transport(200, { items: [{ id: P, code: 'PRJ', title: 'Site', name: 'Brand' }] }),
    );
    expect(await api.projects()).toEqual([{ id: P, label: 'PRJ · Site' }]);
    expect(await api.brands()).toEqual([{ id: P, label: 'Brand' }]);
  });
});
