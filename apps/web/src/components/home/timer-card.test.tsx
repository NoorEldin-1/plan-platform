// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hms, TimerValue } from './timer-card';

describe('hms', () => {
  it('formats seconds as HH:MM:SS', () => {
    expect(hms(0)).toBe('00:00:00');
    expect(hms(5100)).toBe('01:25:00');
    expect(hms(86_399)).toBe('23:59:59');
  });
});

describe('TimerValue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('shows zero when there is no running entry', () => {
    render(<TimerValue startedAt={null} />);
    expect(screen.getByRole('timer')).toHaveTextContent('00:00:00');
  });

  it('counts up from the start time every second', () => {
    render(<TimerValue startedAt="2026-12-14T09:58:30Z" />);
    expect(screen.getByRole('timer')).toHaveTextContent('00:01:30');
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('00:01:33');
  });
});
