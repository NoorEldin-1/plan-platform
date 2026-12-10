import { describe, expect, it } from 'vitest';
import { safeReturnTo } from './return-to';

describe('safeReturnTo', () => {
  it.each(['/projects', '/projects/p1/board?view=kanban', '/me/tasks?x=1&y=2', '/'])(
    'keeps the local path %s',
    (p) => {
      expect(safeReturnTo(p)).toBe(p);
    },
  );

  it.each([
    'https://evil.test/',
    'http://evil.test',
    '//evil.test',
    '///evil.test',
    '/\\evil.test',
    '\\\\evil.test',
    'javascript:alert(1)',
    'data:text/html,hi',
    '/%2f%2fevil.test'.replace('%2f%2f', '//'),
    ' /dashboard',
    'dashboard',
    '',
    '/path\r\nSet-Cookie: x=1',
    '/a\u0000b',
  ])('rejects %j', (p) => {
    expect(safeReturnTo(p)).toBe('/dashboard');
  });

  it('never loops back into the auth flow', () => {
    expect(safeReturnTo('/auth/login')).toBe('/dashboard');
    expect(safeReturnTo('/auth/callback?code=1')).toBe('/dashboard');
    expect(safeReturnTo('/login')).toBe('/dashboard');
    expect(safeReturnTo('/loginx')).toBe('/loginx');
  });

  it('rejects non-strings and absurd lengths', () => {
    expect(safeReturnTo(undefined)).toBe('/dashboard');
    expect(safeReturnTo(['/a'])).toBe('/dashboard');
    expect(safeReturnTo(`/${'a'.repeat(3000)}`)).toBe('/dashboard');
  });

  it('uses the supplied fallback', () => {
    expect(safeReturnTo('https://evil.test', '/select-organization')).toBe('/select-organization');
  });

  it('drops the fragment', () => {
    expect(safeReturnTo('/projects#section')).toBe('/projects');
  });
});
