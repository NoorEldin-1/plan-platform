// Standalone entry for the `mock-llm` compose service: `node --experimental-strip-types mock-server/main.ts`.
import { startMockLlm } from './mock-llm.ts';

const port = Number(process.env.PORT ?? 4910);
const host = process.env.HOST ?? '0.0.0.0';
const mock = await startMockLlm({ port, host });
console.log(`mock LLM (TEST MODE) listening on ${mock.url}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => void mock.close().then(() => process.exit(0)));
}
