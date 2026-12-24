import { describe, expect, it } from 'vitest';
import { linkProblem } from './link-problem';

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
