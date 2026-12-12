// Standalone entry for the compose service: `node --experimental-strip-types mock-server/main.ts`.
import { startMockProvider } from './mock-provider.ts';

const port = Number(process.env.PORT ?? 4900);
const host = process.env.HOST ?? '0.0.0.0';
const mock = await startMockProvider({ port, host });
console.log(`mock social provider (TEST MODE) listening on ${mock.url}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => void mock.close().then(() => process.exit(0)));
}
