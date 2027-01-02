import { describe, expect, it } from 'vitest';
import { ByteBudget } from './byte-budget.js';

const settled = async (p: Promise<unknown>): Promise<boolean> => {
  let done = false;
  void p.then(() => (done = true));
  await new Promise((r) => setImmediate(r));
  return done;
};

describe('ByteBudget', () => {
  it('never lets more bytes in than the limit, and serves in order', async () => {
    const budget = new ByteBudget(100);
    const a = await budget.acquire(60);
    const big = budget.acquire(80);
    const small = budget.acquire(10); // would fit, but the big one came first
    expect(await settled(big)).toBe(false);
    expect(await settled(small)).toBe(false);
    a();
    const releaseBig = await big;
    await small;
    expect(budget.inUse).toBe(90);
    releaseBig();
    releaseBig(); // harmless
    expect(budget.inUse).toBe(10);
  });

  it('something larger than the whole budget runs alone', async () => {
    const budget = new ByteBudget(100);
    const huge = await budget.acquire(5000);
    const next = budget.acquire(1);
    expect(await settled(next)).toBe(false);
    huge();
    await next;
    expect(budget.inUse).toBe(1);
  });
});
