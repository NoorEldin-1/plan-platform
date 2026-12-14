// Fail-fast entrypoint of the production web image (task 4.10). Next.js may only LOG an error thrown by the
// start-up check in its `register()` hook (task 4.8a) and keep serving pages; this wrapper guarantees the container
// exits non-zero instead: it validates the required trust settings itself, then starts the standalone server and
// turns any uncaught start-up error into an exit.
const fail = (message) => {
  console.error(`[web] refusing to start: ${message}`);
  process.exit(1);
};

const secret = process.env.INTERNAL_PROXY_SECRET?.trim();
if (!secret) fail('INTERNAL_PROXY_SECRET is required in production');
if (secret.length < 32) fail('INTERNAL_PROXY_SECRET must be at least 32 characters');
const hops = process.env.TRUSTED_PROXY_HOPS?.trim();
if (!hops) fail('TRUSTED_PROXY_HOPS is required in production');
if (!/^[0-5]$/.test(hops)) fail('TRUSTED_PROXY_HOPS must be an integer between 0 and 5');

process.on('uncaughtException', (err) => fail(err instanceof Error ? err.message : String(err)));
process.on('unhandledRejection', (err) => fail(err instanceof Error ? err.message : String(err)));

await import('./server.js');
