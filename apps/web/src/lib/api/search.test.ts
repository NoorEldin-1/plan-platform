import { describe, expect, it, vi } from 'vitest';
import type { OrgTransport } from './org';
import { createHttpSearchApi } from './search';

const empty = { q: 'x', groups: { projects: [], tasks: [], people: [], articles: [] } };
const transport = () => {
  const request = vi.fn(async () => ({ status: 200, body: empty }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('search client', () => {
  it('is keyword only unless the search was submitted', async () => {
    const { t, request } = transport();
    const api = createHttpSearchApi(t);
    await api.search('leave requests');
    expect(request).toHaveBeenLastCalledWith('GET', '/search?q=leave+requests');
    await api.search('leave requests', 'articles', { semantic: false });
    expect(request).toHaveBeenLastCalledWith('GET', '/search?q=leave+requests&type=articles');
  });

  it('asks for the semantic half on submit, from 3 characters', async () => {
    const { t, request } = transport();
    const api = createHttpSearchApi(t);
    await api.search('leave requests', undefined, { semantic: true });
    expect(request).toHaveBeenLastCalledWith('GET', '/search?q=leave+requests&semantic=1');
    await api.search('ab', undefined, { semantic: true });
    expect(request).toHaveBeenLastCalledWith('GET', '/search?q=ab');
  });
});
