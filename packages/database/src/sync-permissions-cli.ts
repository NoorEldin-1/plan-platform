import { closeDb } from './client.js';
import { runPermissionSync } from './permission-sync.js';

try {
  process.loadEnvFile(new URL('../../../.env', import.meta.url));
} catch {
  // no .env: rely on the process environment
}

runPermissionSync()
  .then((n) => console.log(`permission catalog synced: ${n} key(s) added`))
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
