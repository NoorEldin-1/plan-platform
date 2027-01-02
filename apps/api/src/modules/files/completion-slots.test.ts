import { describe, expect, it } from 'vitest';
import { CompletionSlots } from './completion-slots.js';

describe('CompletionSlots', () => {
  it('refuses when full and accepts again once a slot is free', () => {
    const slots = new CompletionSlots(2);
    const a = slots.tryAcquire('a');
    expect(a).not.toBeNull();
    expect(slots.tryAcquire('b')).not.toBeNull();
    expect(slots.tryAcquire('c')).toBeNull();
    a!();
    expect(slots.tryAcquire('c')).not.toBeNull();
  });

  it('never runs one file twice at once', () => {
    const slots = new CompletionSlots(4);
    const first = slots.tryAcquire('a');
    expect(slots.tryAcquire('a')).toBeNull();
    first!();
    expect(slots.tryAcquire('a')).not.toBeNull();
  });
});
