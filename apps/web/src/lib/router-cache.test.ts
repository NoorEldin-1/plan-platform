import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config';

const src = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8');

/**
 * `experimental.staleTimes.dynamic` keeps visited dynamic pages in the browser for 30 s. That is only safe while every
 * way of changing WHO or WHAT the person sees clears that cache; these tests pin the setting and those ways.
 */
describe('client router cache', () => {
  it('keeps dynamic pages for 30 seconds', () => {
    expect(nextConfig.experimental?.staleTimes?.dynamic).toBe(30);
  });

  it('signs out through a native form post (a full document navigation discards the cache)', () => {
    const signOut = src('components/sign-out.tsx');
    expect(signOut).toMatch(/<form[^>]*method="post"[^>]*action="\/auth\/logout"/);
    expect(signOut).not.toMatch(/router\.(push|replace)\(['"`]\/auth\/logout/);
    expect(signOut).not.toMatch(/preventDefault/);
  });

  it.each([
    ['components/shell/topbar.tsx', 'COOKIES.org'],
    ['components/shell/topbar.tsx', 'COOKIES.role'],
    ['app/(bare)/select-organization/select-organization-view.tsx', 'COOKIES.org'],
    ['components/invitations/invite-view.tsx', 'COOKIES.org'],
    ['lib/prefs-context.tsx', 'COOKIES.locale'],
  ])('%s refreshes the router after writing %s', (file, cookie) => {
    const text = src(file);
    const at = text.indexOf(`writeCookie(${cookie}`);
    expect(at, `${file} writes ${cookie}`).toBeGreaterThan(-1);
    // the refresh follows the write within the same handler
    expect(text.slice(at, at + 400)).toMatch(/router\.refresh\(\)/);
  });
});
