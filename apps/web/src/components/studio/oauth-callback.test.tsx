// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../messages/en.json';

vi.mock('../../app/(shell)/studio/actions', () => ({ oauthCallbackAction: vi.fn() }));

import { oauthCallbackAction } from '../../app/(shell)/studio/actions';
import { OauthCallback } from './oauth-callback';

const view = (props: { state?: string; code?: string; error?: string }) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <OauthCallback state={props.state} code={props.code} error={props.error} />
    </NextIntlClientProvider>,
  );

afterEach(() => vi.clearAllMocks());

describe('OauthCallback', () => {
  it('posts the state and code exactly once, even when it re-renders, and clears the address', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    vi.mocked(oauthCallbackAction).mockResolvedValue({
      ok: true,
      data: { displayName: 'Mock acct' } as never,
    });
    const { rerender } = view({ state: 's'.repeat(20), code: 'abc' });
    rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <OauthCallback state={'s'.repeat(20)} code="abc" error={undefined} />
      </NextIntlClientProvider>,
    );
    await waitFor(() => expect(screen.getByText('Mock acct is connected.')).toBeTruthy());
    expect(oauthCallbackAction).toHaveBeenCalledTimes(1);
    expect(oauthCallbackAction).toHaveBeenCalledWith({ state: 's'.repeat(20), code: 'abc' });
    expect(replace).toHaveBeenCalled();
  });

  it('never calls the API without a state or an answer', async () => {
    view({});
    expect((await screen.findByRole('alert')).textContent).toContain('needs the answer');
    expect(oauthCallbackAction).not.toHaveBeenCalled();
  });

  it.each([
    ['FORBIDDEN', 'do not have permission'],
    ['STALE_VERSION', 'Someone else changed'],
    ['NOT_FOUND', 'no longer exists'],
    ['SOCIAL_INVALID_OAUTH_STATE', 'invalid or expired'],
  ])('explains %s specifically', async (code, text) => {
    vi.mocked(oauthCallbackAction).mockResolvedValue({
      ok: false,
      error: { status: 400, code, message: '' },
    });
    view({ state: 's'.repeat(20), code: 'abc' });
    expect((await screen.findByRole('alert')).textContent).toContain(text);
  });
});
