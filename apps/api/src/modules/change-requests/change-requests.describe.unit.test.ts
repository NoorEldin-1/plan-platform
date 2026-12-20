import { describe, expect, it } from 'vitest';
import { tailoringText } from './change-requests.describe.js';

describe('tailoringText', () => {
  it('reads the merges of a tailoring payload in both languages', () => {
    const payload = {
      actions: [
        { kind: 'merge', from: 'S4', to: 'S3' },
        { kind: 'merge', from: 'S10', to: 'internal_demo' },
      ],
      reason: 'x',
    };
    expect(tailoringText(payload)).toEqual({
      en: 'S4 into S3, S10 into an internal demo',
      ar: 'S4 في S3، S10 في عرض داخلي',
    });
  });
  it('is empty for anything else', () => {
    expect(tailoringText(null)).toEqual({ en: '', ar: '' });
    expect(tailoringText({ actions: 'x' })).toEqual({ en: '', ar: '' });
  });
});
