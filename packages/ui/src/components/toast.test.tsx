import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from './toast';

function Trigger({ duration }: { duration?: number }) {
  const toast = useToast();
  return <button onClick={() => toast('Saved changes', { duration })}>fire</button>;
}

describe('Toast', () => {
  it('has a polite live region from the start', () => {
    render(
      <ToastProvider>
        <div />
      </ToastProvider>,
    );
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();
  });

  it('shows a toast with the message', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'fire' }));
    expect(screen.getByRole('status')).toHaveTextContent('Saved changes');
  });

  it('stacks multiple toasts', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button'));
    await user.click(screen.getByRole('button'));
    expect(screen.getAllByText('Saved changes')).toHaveLength(2);
  });

  it('auto-dismisses after the duration', () => {
    vi.useFakeTimers();
    try {
      render(
        <ToastProvider>
          <Trigger duration={1000} />
        </ToastProvider>,
      );
      act(() => screen.getByRole('button').click());
      expect(screen.getByText('Saved changes')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1100);
      });
      expect(screen.queryByText('Saved changes')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('duration 0 keeps the toast', () => {
    vi.useFakeTimers();
    try {
      render(
        <ToastProvider>
          <Trigger duration={0} />
        </ToastProvider>,
      );
      act(() => screen.getByRole('button').click());
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText('Saved changes')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws without provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Trigger />)).toThrow(/ToastProvider/);
    spy.mockRestore();
  });
});
