import { createHealthServer } from './health-server.js';

const port = Number(process.env.WORKER_PORT ?? 4100);
const server = createHealthServer();

server.listen(port, () => {
  console.log(`worker health listening on :${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
