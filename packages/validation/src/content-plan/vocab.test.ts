import { describe, expect, it } from 'vitest';
import { findChannel, findStatus, findType, fold } from './vocab.js';

describe('content plan vocabulary', () => {
  it('reads platforms in English and Arabic spellings', () => {
    expect(findChannel('X / Twitter')).toBe('x');
    expect(findChannel('إنستجرام')).toBe('instagram');
    expect(findChannel(' WhatsApp ')).toBe('whatsapp');
  });
  it('reads statuses and types, and says when it cannot', () => {
    expect(findStatus('تم النشر')).toBe('published');
    expect(findStatus('على One OS')).toBe('sent');
    expect(findType('Reels')).toBe('reel');
    expect(findType('??')).toBeNull();
  });
  it('folds letter forms, marks, digits and spacing', () => {
    expect(fold('  الخُطّة   ٢٠٢٦ ')).toBe(fold('الخطه 2026'));
  });
});
