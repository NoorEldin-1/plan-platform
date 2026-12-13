import { beforeEach, describe, expect, it, vi } from 'vitest';

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const getSession = vi.fn();
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ notFound: () => notFound() }));
vi.mock('./session', () => ({ getSession: () => getSession() }));

const { requireFeatureOr404 } = await import('./feature-guard');

describe('requireFeatureOr404', () => {
  beforeEach(() => {
    notFound.mockClear();
    getSession.mockReset();
  });

  it('renders the 404 when the organization has the feature off', async () => {
    getSession.mockResolvedValue({ featureFlags: ['automation'] });
    await expect(requireFeatureOr404('ai')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it('lets the page render when the feature is on', async () => {
    getSession.mockResolvedValue({ featureFlags: ['ai'] });
    await expect(requireFeatureOr404('ai')).resolves.toBeUndefined();
    expect(notFound).not.toHaveBeenCalled();
  });
});
