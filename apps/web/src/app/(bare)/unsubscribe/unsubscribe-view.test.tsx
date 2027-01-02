// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../messages/en.json';
import { unsubscribeAction } from './actions';
import type { UnsubscribeResult } from './_lib/api';
import { UnsubscribeView } from './unsubscribe-view';

vi.mock('./actions', () => ({ unsubscribeAction: vi.fn() }));

const show = (link: UnsubscribeResult) =>
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <UnsubscribeView token="tok" link={link} />
    </NextIntlClientProvider>,
  );
const state = () => screen.getByTestId('unsubscribe').getAttribute('data-state');

describe('UnsubscribeView', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('names the kind of e-mail, and stops it only when the button is pressed', async () => {
    vi.mocked(unsubscribeAction).mockResolvedValue({ kind: 'ok', category: 'mention' });
    show({ kind: 'ok', category: 'mention' });
    expect(screen.getByText(/Mentions & comments/)).toBeTruthy();
    expect(unsubscribeAction).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('unsubscribe-confirm'));
    await waitFor(() => expect(state()).toBe('done'));
    expect(unsubscribeAction).toHaveBeenCalledWith('tok');
    expect(screen.queryByTestId('unsubscribe-confirm')).toBeNull();
    expect(screen.getByTestId('unsubscribe-preferences').getAttribute('href')).toBe(
      '/notifications',
    );
  });

  it('offers the preferences when the link is not valid, and another try after a failure', async () => {
    show({ kind: 'invalid' });
    expect(state()).toBe('invalid');
    expect(screen.queryByTestId('unsubscribe-confirm')).toBeNull();
    cleanup();

    vi.mocked(unsubscribeAction).mockResolvedValue({ kind: 'unavailable' });
    show({ kind: 'ok', category: 'task' });
    await userEvent.click(screen.getByTestId('unsubscribe-confirm'));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByTestId('unsubscribe-confirm')).toBeTruthy();
  });
});
