#!/usr/bin/env node
// Allows the web origin(s) to upload and download through presigned URLs (S3 bucket CORS).
//   node infrastructure/seaweedfs/configure-cors.mjs http://localhost:3000 [more origins...]
// Reads S3_ENDPOINT / S3_BUCKET / S3_ACCESS_KEY / S3_SECRET_KEY / S3_REGION from the environment (see .env.example).
// Idempotent. Requires `pnpm --filter @plan/storage build`. Production: run once per bucket with the real web origin
// (never `*`), or apply the same CORS rule with your provider's tooling (see docs/deployment.md).
import { createObjectStore, loadStorageConfig } from '../../packages/storage/dist/index.js';

const origins = process.argv.slice(2);
if (origins.length === 0) {
  console.error('usage: configure-cors.mjs <web origin> [...]');
  process.exit(2);
}
await createObjectStore(loadStorageConfig(process.env)).putBucketCors(origins);
console.log(`bucket CORS set for ${origins.join(', ')}`);
