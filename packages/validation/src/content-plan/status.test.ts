import { describe, expect, it } from 'vitest';
import { channelsAfterStatus, isLate, statusAfterChannels } from './status.js';

describe('statusAfterChannels', () => {
  it('is published only when every platform is out', () => {
    expect(statusAfterChannels('scheduled', ['published', 'published'])).toBe('published');
    expect(statusAfterChannels('scheduled', ['published', 'pending'])).toBe('scheduled');
  });
  it('is failed while any platform failed', () => {
    expect(statusAfterChannels('scheduled', ['published', 'failed'])).toBe('failed');
  });
  it('goes back to scheduled when a mark is removed', () => {
    expect(statusAfterChannels('published', ['published', 'pending'])).toBe('scheduled');
    expect(statusAfterChannels('failed', ['published', 'pending'])).toBe('scheduled');
  });
  it('keeps the status of a post without platforms', () => {
    expect(statusAfterChannels('idea', [])).toBe('idea');
  });
});

describe('channelsAfterStatus', () => {
  it('published marks all, failed marks the rest, earlier statuses clear', () => {
    expect(channelsAfterStatus('published', ['pending', 'failed'])).toEqual([
      'published',
      'published',
    ]);
    expect(channelsAfterStatus('failed', ['published', 'pending'])).toEqual([
      'published',
      'failed',
    ]);
    expect(channelsAfterStatus('ready', ['published', 'failed'])).toEqual(['pending', 'pending']);
  });
});

describe('isLate', () => {
  const now = new Date('2026-12-28T15:30:00Z'); // 17:30 in Cairo
  const post = (plannedTime: string | null, status = 'scheduled' as const) => ({
    plannedDate: '2026-12-28',
    plannedTime,
    status,
  });
  it('uses the time zone of the organization', () => {
    expect(isLate(post('17:00'), now, 'Africa/Cairo')).toBe(true);
    expect(isLate(post('17:00'), now, 'UTC')).toBe(false);
  });
  it('a post without a time is late only the next day', () => {
    expect(isLate(post(null), now, 'Africa/Cairo')).toBe(false);
    expect(isLate({ ...post(null), plannedDate: '2026-12-27' }, now, 'Africa/Cairo')).toBe(true);
  });
  it('published and failed posts are not late', () => {
    expect(isLate({ ...post('09:00'), status: 'published' }, now, 'Africa/Cairo')).toBe(false);
    expect(isLate({ ...post('09:00'), status: 'failed' }, now, 'Africa/Cairo')).toBe(false);
  });
});
