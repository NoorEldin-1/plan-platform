import { describe, expect, it, vi } from 'vitest';
import { end } from './realtime.service.js';

describe('closing a Valkey connection', () => {
  it('waits for QUIT while the connection works', async () => {
    const calls: string[] = [];
    await end({
      quit: async () => {
        calls.push('quit');
        return 'OK' as const;
      },
      disconnect: () => void calls.push('disconnect'),
    });
    expect(calls).toEqual(['quit', 'disconnect']);
  });

  it('gives up on a QUIT that never answers, so the process can exit', async () => {
    const disconnect = vi.fn();
    await end({ quit: () => new Promise<never>(() => undefined), disconnect }, 10);
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('survives a QUIT that fails', async () => {
    const disconnect = vi.fn();
    await end({ quit: () => Promise.reject(new Error('Connection is closed.')), disconnect });
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
