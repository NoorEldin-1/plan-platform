import { connect, type Socket } from 'node:net';
import type { ScannerConfig } from './config.js';
import { ScannerUnavailableError } from './errors.js';

export type ScanVerdict = { status: 'clean' } | { status: 'infected'; signature: string };

export interface Scanner {
  scan(data: Buffer): Promise<ScanVerdict>;
  ping(): Promise<void>;
}

const CHUNK = 64 * 1024;

/**
 * clamd client over TCP (`zINSTREAM`): the bytes are streamed to the daemon, so nothing is written to disk and
 * no path is ever shared. Anything but a definite "OK" / "FOUND" (timeout, ERROR, closed socket, size limit) is
 * {@link ScannerUnavailableError}: the caller must keep the file unusable and retry. FAIL CLOSED.
 */
export function createClamavScanner(config: ScannerConfig): Scanner {
  function exchange(write: (socket: Socket) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: config.host, port: config.port });
      const chunks: Buffer[] = [];
      let settled = false;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };
      socket.setTimeout(config.timeoutMs, () =>
        finish(() => reject(new ScannerUnavailableError('virus scanner timed out'))),
      );
      socket.on('error', (e) =>
        finish(() =>
          reject(new ScannerUnavailableError(`virus scanner unreachable: ${e.message}`)),
        ),
      );
      socket.on('data', (d) => chunks.push(d));
      socket.on('end', () =>
        finish(() => resolve(Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim())),
      );
      socket.on('close', () =>
        finish(() => resolve(Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim())),
      );
      socket.on('connect', () => write(socket));
    });
  }

  return {
    async ping() {
      const reply = await exchange((s) => s.write('zPING\0'));
      if (reply !== 'PONG')
        throw new ScannerUnavailableError(`unexpected scanner reply: ${reply.slice(0, 80)}`);
    },
    async scan(data) {
      const reply = await exchange((s) => {
        s.write('zINSTREAM\0');
        for (let off = 0; off < data.length; off += CHUNK) {
          const part = data.subarray(off, Math.min(off + CHUNK, data.length));
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          s.write(len);
          s.write(part);
        }
        s.write(Buffer.alloc(4)); // zero-length chunk ends the stream
      });
      // "stream: OK" | "stream: <signature> FOUND" | "... ERROR"
      if (/^stream: OK$/.test(reply)) return { status: 'clean' };
      const found = /^stream: (.{1,200}) FOUND$/.exec(reply);
      if (found?.[1]) return { status: 'infected', signature: found[1] };
      throw new ScannerUnavailableError(
        `virus scanner gave no verdict: ${reply.slice(0, 120) || '(empty)'}`,
      );
    },
  };
}
