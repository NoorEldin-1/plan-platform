import { describe, expect, it, vi } from 'vitest';
import { createHttpGoalsApi, percent } from './goals';
import { createHttpKnowledgeApi, plainToRich, richParagraphs, snippetParts } from './knowledge';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('goals client', () => {
  it('sends only the filters that are set', async () => {
    const { t, request } = transport(200, { items: [], canCreate: false });
    const api = createHttpGoalsApi(t);
    await api.list();
    expect(request).toHaveBeenLastCalledWith('GET', '/goals/objectives');
    await api.list({ status: 'active', q: 'grow & scale' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/goals/objectives?status=active&q=grow+%26+scale',
    );
  });

  it('posts a check-in to the key result and surfaces API errors', async () => {
    const ok = transport(201, {});
    await createHttpGoalsApi(ok.t).checkIn('k/1', { value: 5, confidence: 'at_risk' });
    expect(ok.request).toHaveBeenCalledWith('POST', '/goals/key-results/k%2F1/check-ins', {
      value: 5,
      confidence: 'at_risk',
    });
    const bad = transport(409, { error: { code: 'OBJECTIVE_NOT_ACTIVE', message: 'no' } });
    const err = await createHttpGoalsApi(bad.t)
      .checkIn('k', { value: 1, confidence: 'on_track' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 409, code: 'OBJECTIVE_NOT_ACTIVE' });
  });

  it('turns a ratio string into whole percent', () => {
    expect(percent('0.2500')).toBe(25);
    expect(percent(null)).toBe(0);
    expect(percent('x')).toBe(0);
  });
});

describe('knowledge client', () => {
  it('builds list, review and search requests', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpKnowledgeApi(t);
    await api.listDocuments({ folderId: 'f1', status: 'published' });
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/knowledge/documents?folderId=f1&status=published',
    );
    await api.listDocuments({ root: true });
    expect(request).toHaveBeenLastCalledWith('GET', '/knowledge/documents?root=1');
    await api.review('d1', { expectedVersion: 3, decision: 'approve' });
    expect(request).toHaveBeenLastCalledWith('POST', '/knowledge/documents/d1/review', {
      expectedVersion: 3,
      decision: 'approve',
    });
    await api.search('brand guide', 10);
    expect(request).toHaveBeenLastCalledWith('GET', '/knowledge/search?q=brand+guide&limit=10');
  });
});

describe('knowledge helpers', () => {
  it('splits highlighted snippets without ever producing markup', () => {
    expect(snippetParts('a <<b>> c <<d>>')).toEqual([
      { text: 'a ', match: false },
      { text: 'b', match: true },
      { text: ' c ', match: false },
      { text: 'd', match: true },
    ]);
    expect(snippetParts('<script>')).toEqual([{ text: '<script>', match: false }]);
  });

  it('round-trips plain text through a rich document', () => {
    const doc = plainToRich('One\n\nTwo lines\nstill two');
    expect(richParagraphs(doc)).toEqual(['One', 'Two lines\nstill two']);
    expect(richParagraphs(null)).toEqual([]);
  });
});
