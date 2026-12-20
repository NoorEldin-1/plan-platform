import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/[id]/procedure/actions', () => ({}));

const { linkProblem } = await import('./procedure-view');

describe('linkProblem', () => {
  it('names the reason a link cannot be saved', () => {
    expect(linkProblem('url', '')).toBe('linkEmpty');
    expect(linkProblem('url', 'http://x.test')).toBe('linkHttps');
    expect(linkProblem('url', 'plane.autoaimagix.com/knowledge')).toBe('linkHttps');
  });
  it('accepts any https address, including one already linked elsewhere', () => {
    expect(linkProblem('url', 'https://plane.autoaimagix.com/knowledge')).toBeNull();
    expect(linkProblem('knowledge', 'abc')).toBeNull();
  });
});
