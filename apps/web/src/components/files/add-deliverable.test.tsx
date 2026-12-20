// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import { createDeliverableAction } from '../../app/(shell)/projects/[id]/files/actions';
import { AddDeliverable } from './add-deliverable';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../../app/(shell)/projects/[id]/files/actions', () => ({
  createDeliverableAction: vi.fn(),
}));

describe('AddDeliverable', () => {
  it('adds a named deliverable to the project (Arabic)', async () => {
    vi.mocked(createDeliverableAction).mockResolvedValue({
      ok: true,
      data: {} as never,
    });
    render(
      <NextIntlClientProvider locale="ar" messages={ar}>
        <ToastProvider>
          <AddDeliverable projectId="p1" />
        </ToastProvider>
      </NextIntlClientProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'إضافة مُخرَج' }));
    await userEvent.type(screen.getByTestId('deliverable-name'), 'إثبات المفهوم');
    await userEvent.click(screen.getByTestId('deliverable-save'));
    await waitFor(() =>
      expect(createDeliverableAction).toHaveBeenCalledWith('p1', {
        name: 'إثبات المفهوم',
        required: true,
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
