import { describe, expect, it, vi } from 'vitest';
import { createHttpContentApprovalsApi } from './content-approvals';
import { OrgApiError, type OrgTransport } from './org';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpContentApprovalsApi', () => {
  it('asks for the preview of one request with an encoded id', async () => {
    const { t, request } = transport(200, { requestId: 'r/1' });
    await createHttpContentApprovalsApi(t).preview('r/1');
    expect(request).toHaveBeenCalledWith('GET', '/content/approvals/r%2F1/preview', undefined);
  });

  it('asks for summaries in one call, capped, and not at all for an empty list', async () => {
    const { t, request } = transport(200, { items: [{ requestId: 'a' }] });
    const api = createHttpContentApprovalsApi(t);
    expect(await api.summaries([])).toEqual([]);
    expect(request).not.toHaveBeenCalled();
    expect(await api.summaries(['a', 'b'])).toEqual([{ requestId: 'a' }]);
    expect(request).toHaveBeenCalledWith(
      'GET',
      '/content/approvals/summaries?requestIds=a%2Cb',
      undefined,
    );
    const many = Array.from({ length: 80 }, (_, i) => `id${i}`);
    await api.summaries(many);
    const url = (request.mock.calls.at(-1) as unknown as [string, string])[1];
    expect(decodeURIComponent(url).split('=')[1]!.split(',')).toHaveLength(50);
  });

  it('turns an error response into an OrgApiError with the API code', async () => {
    const { t } = transport(404, {
      error: { code: 'NOT_FOUND', message: 'nope', correlationId: 'c' },
    });
    await expect(createHttpContentApprovalsApi(t).preview('x')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    await expect(createHttpContentApprovalsApi(t).preview('x')).rejects.toBeInstanceOf(OrgApiError);
    const bare = transport(502, 'bad gateway');
    await expect(createHttpContentApprovalsApi(bare.t).preview('x')).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
    });
  });
});
