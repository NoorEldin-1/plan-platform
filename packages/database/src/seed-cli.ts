import { closeDb } from './client.js';
import { seed } from './seed.js';

try {
  process.loadEnvFile(new URL('../../../.env', import.meta.url));
} catch {
  // no .env: rely on the process environment
}

seed()
  .then(() => console.log('seed complete: Org A, Org B, 3 demo users'))
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
