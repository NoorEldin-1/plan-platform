import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMatchMedia } from '../test/setup';
import { EXIT_MS, prefersReducedMotion, usePresence } from './motion';

function Probe({ open }: { open: boolean }) {
  const { mounted, leaving } = usePresence(open);
  return mounted ? <div data-testid="p" className={leaving ? 'is-leaving' : ''} /> : null;
}

afterEach(() => {
  vi.useRealTimers();
  mockMatchMedia(true);
});

describe('motion', () => {
  it('prefersReducedMotion follows the media query', () => {
    mockMatchMedia(true);
    expect(prefersReducedMotion()).toBe(true);
    mockMatchMedia(false);
    expect(prefersReducedMotion()).toBe(false);
  });

  it('reduced motion: unmounts immediately on close', () => {
    mockMatchMedia(true);
    const { rerender } = render(<Probe open />);
    expect(screen.getByTestId('p')).toBeInTheDocument();
    rerender(<Probe open={false} />);
    expect(screen.queryByTestId('p')).toBeNull();
  });

  it('full motion: stays mounted with is-leaving until the exit finishes', () => {
    mockMatchMedia(false);
    vi.useFakeTimers();
    const { rerender } = render(<Probe open />);
    rerender(<Probe open={false} />);
    expect(screen.getByTestId('p')).toHaveClass('is-leaving');
    act(() => {
      vi.advanceTimersByTime(EXIT_MS + 20);
    });
    expect(screen.queryByTestId('p')).toBeNull();
  });

  it('reopening during exit cancels the leave', () => {
    mockMatchMedia(false);
    vi.useFakeTimers();
    const { rerender } = render(<Probe open />);
    rerender(<Probe open={false} />);
    rerender(<Probe open />);
    act(() => {
      vi.advanceTimersByTime(EXIT_MS + 20);
    });
    expect(screen.getByTestId('p')).not.toHaveClass('is-leaving');
  });
});
