import { describe, expect, it } from 'vitest';
import { canSeeDocument, type DocumentStatus } from './knowledge.access.js';

const base = { canRead: true, canManage: false, isAuthor: false, isReviewer: false };

describe('canSeeDocument', () => {
  it('shows published documents to readers only', () => {
    expect(canSeeDocument({ ...base, status: 'published' })).toBe(true);
    expect(canSeeDocument({ ...base, canRead: false, status: 'published' })).toBe(false);
  });
  it.each<DocumentStatus>(['draft', 'in_review', 'archived'])(
    'hides a %s from plain readers',
    (status) => {
      expect(canSeeDocument({ ...base, status })).toBe(false);
    },
  );
  it.each<DocumentStatus>(['draft', 'in_review', 'archived'])(
    'shows a %s to its author, reviewer and managers',
    (status) => {
      expect(canSeeDocument({ ...base, status, isAuthor: true })).toBe(true);
      expect(canSeeDocument({ ...base, status, isReviewer: true })).toBe(true);
      expect(canSeeDocument({ ...base, status, canManage: true })).toBe(true);
    },
  );
  it('never shows anything without read access, even to the author', () => {
    expect(canSeeDocument({ ...base, canRead: false, status: 'draft', isAuthor: true })).toBe(
      false,
    );
  });
});
