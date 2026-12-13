import { describe, expect, it } from 'vitest';
import { PublishingRunner } from './runner.js';

describe('PublishingRunner.countStalled', () => {
  it('asks the dedicated, unlimited count function with the stuck threshold', async () => {
    const calls: unknown[][] = [];
    const db = {
      $queryRaw: async (...args: unknown[]) => {
        calls.push(args);
        return [{ n: 4 }];
      },
    };
    const runner = new PublishingRunner({
      db,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      config: { stuckAfterSeconds: 300 },
    } as never);
    expect(await runner.countStalled()).toBe(4);
    const [strings, ...values] = calls[0] as [string[], ...unknown[]];
    expect(strings.join('?')).toContain('plan_publishing_stalled_count');
    expect(strings.join('?')).not.toContain('plan_publishing_due');
    expect(values).toEqual([300]);
  });
});
