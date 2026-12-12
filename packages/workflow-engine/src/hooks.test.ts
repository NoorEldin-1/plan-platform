import { describe, expect, it } from 'vitest';
import { ResourceHookRegistry, type ResourceTransitionHook } from './hooks.js';

const hook = (resourceType: string): ResourceTransitionHook => ({
  resourceType,
  onOutcome: async () => undefined,
});

describe('ResourceHookRegistry', () => {
  it('registers, looks up and lists hooks', () => {
    const r = new ResourceHookRegistry();
    r.register(hook('task'));
    r.register(hook('timesheet'));
    expect(r.has('task')).toBe(true);
    expect(r.get('timesheet')?.resourceType).toBe('timesheet');
    expect(r.get('nope')).toBeUndefined();
    expect(r.list()).toEqual(['task', 'timesheet']);
  });
  it('refuses a second hook for the same type', () => {
    const r = new ResourceHookRegistry();
    r.register(hook('task'));
    expect(() => r.register(hook('task'))).toThrow(/already registered/);
  });
  it('refuses a blank resource type', () => {
    expect(() => new ResourceHookRegistry().register(hook('  '))).toThrow(/resourceType/);
  });
});
