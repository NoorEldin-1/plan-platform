import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createClamavScanner } from './clamav.js';
import { ScannerUnavailableError } from './errors.js';

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

/** A fake clamd: records what it received and answers with `reply` once the stream terminator arrives. */
async function fakeClamd(reply: string | ((received: Buffer) => string) | 'hang' | 'close') {
  const received: Buffer[] = [];
  server = createServer((socket) => {
    socket.on('data', (d) => {
      received.push(d);
      const all = Buffer.concat(received);
      if (
        all.subarray(0, 10).toString() === 'zINSTREAM\0' &&
        all.subarray(all.length - 4).equals(Buffer.alloc(4))
      ) {
        if (reply === 'hang') return;
        if (reply === 'close') return void socket.destroy();
        socket.end(`${typeof reply === 'function' ? reply(all) : reply}\0`);
      } else if (all.toString() === 'zPING\0') {
        socket.end('PONG\0');
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return { port, received };
}

describe('clamd client', () => {
  it('frames the stream as zINSTREAM + length-prefixed chunks + zero terminator', async () => {
    const { port, received } = await fakeClamd('stream: OK');
    const scanner = createClamavScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
    const data = Buffer.alloc(70_000, 7); // two chunks (64 KiB + rest)
    expect(await scanner.scan(data)).toEqual({ status: 'clean' });
    const all = Buffer.concat(received);
    expect(all.subarray(0, 10).toString()).toBe('zINSTREAM\0');
    expect(all.readUInt32BE(10)).toBe(65536);
    expect(all.readUInt32BE(10 + 4 + 65536)).toBe(70_000 - 65536);
    expect(all.subarray(all.length - 4).equals(Buffer.alloc(4))).toBe(true);
  });

  it('reports a detection with its signature', async () => {
    const { port } = await fakeClamd('stream: Win.Test.EICAR_HDB-1 FOUND');
    const scanner = createClamavScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
    expect(await scanner.scan(Buffer.from('x'))).toEqual({
      status: 'infected',
      signature: 'Win.Test.EICAR_HDB-1',
    });
  });

  it('fails closed: errors, timeouts, closed sockets and unknown replies are never "clean"', async () => {
    for (const reply of [
      'INSTREAM size limit exceeded. ERROR',
      'stream: something odd',
      '',
      'close',
    ] as const) {
      const { port } = await fakeClamd(reply);
      const scanner = createClamavScanner({ host: '127.0.0.1', port, timeoutMs: 2000 });
      await expect(scanner.scan(Buffer.from('x'))).rejects.toBeInstanceOf(ScannerUnavailableError);
      await new Promise<void>((r) => server!.close(() => r()));
      server = undefined;
    }
    const { port } = await fakeClamd('hang');
    const scanner = createClamavScanner({ host: '127.0.0.1', port, timeoutMs: 150 });
    await expect(scanner.scan(Buffer.from('x'))).rejects.toThrow(/timed out/);
  });

  it('is unavailable when nothing listens', async () => {
    const scanner = createClamavScanner({ host: '127.0.0.1', port: 1, timeoutMs: 500 });
    await expect(scanner.scan(Buffer.from('x'))).rejects.toBeInstanceOf(ScannerUnavailableError);
    await expect(scanner.ping()).rejects.toBeInstanceOf(ScannerUnavailableError);
  });

  it('ping succeeds on PONG', async () => {
    const { port } = await fakeClamd('stream: OK');
    await createClamavScanner({ host: '127.0.0.1', port, timeoutMs: 2000 }).ping();
  });
});
