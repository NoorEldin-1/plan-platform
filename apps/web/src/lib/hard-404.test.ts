import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

let requestHeaders = new Headers();
vi.mock('next/headers', () => ({ headers: async () => requestHeaders }));
const NOT_FOUND = new Error('NEXT_NOT_FOUND');
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
}));

import { isDocumentRequest, notFoundOnDocumentLoad } from './hard-404';

describe('hard 404 on document requests', () => {
  beforeEach(() => {
    requestHeaders = new Headers();
  });

  it('treats a request without the RSC header as a document load', async () => {
    expect(await isDocumentRequest()).toBe(true);
    requestHeaders = new Headers({ rsc: '1' });
    expect(await isDocumentRequest()).toBe(false);
  });

  it('answers 404 for a missing record on a document load', async () => {
    await expect(notFoundOnDocumentLoad(async () => true)).rejects.toBe(NOT_FOUND);
  });

  it('lets an existing record through', async () => {
    await expect(notFoundOnDocumentLoad(async () => false)).resolves.toBeUndefined();
  });

  it('does not even look the record up during in-app navigation (the skeleton must not wait)', async () => {
    requestHeaders = new Headers({ rsc: '1', 'next-router-prefetch': '1' });
    const isMissing = vi.fn(async () => true);
    await expect(notFoundOnDocumentLoad(isMissing)).resolves.toBeUndefined();
    expect(isMissing).not.toHaveBeenCalled();
  });

  it('does not claim a record is gone when the lookup itself fails', async () => {
    await expect(
      notFoundOnDocumentLoad(async () => {
        throw new Error('API down');
      }),
    ).resolves.toBeUndefined();
  });
});
