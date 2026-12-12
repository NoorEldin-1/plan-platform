import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { createClamavScanner } from './clamav.js';
import type { ScannerConfig, StorageConfig } from './config.js';
import { createObjectStore } from './s3.js';
import { sha256Hex, signRequest } from './sigv4.js';

/**
 * Test infrastructure: REAL SeaweedFS and ClamAV containers (Testcontainers). Exposed only through the
 * `@plan/storage/testing` entry point; nothing here is imported by production code.
 */

const S3_IDENTITIES = JSON.stringify({
  identities: [
    {
      name: 'plan',
      credentials: [{ accessKey: 'plan-test-access-key', secretKey: 'plan-test-secret-key' }],
      actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'],
    },
  ],
});

export interface TestObjectStore {
  config: StorageConfig;
  stop(): Promise<void>;
}

export async function startSeaweedFs(bucket = 'plan-test'): Promise<TestObjectStore> {
  const container = await new GenericContainer('chrislusf/seaweedfs:latest')
    .withCommand([
      'server',
      '-dir=/data',
      '-master.volumeSizeLimitMB=64',
      '-volume.max=20',
      '-s3',
      '-s3.port=8333',
      '-s3.config=/etc/seaweedfs/s3.json',
    ])
    .withCopyContentToContainer([{ content: S3_IDENTITIES, target: '/etc/seaweedfs/s3.json' }])
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forListeningPorts())
    .withStartupTimeout(120_000)
    .start();
  const config: StorageConfig = {
    endpoint: `http://${container.getHost()}:${container.getMappedPort(8333)}`,
    publicEndpoint: `http://${container.getHost()}:${container.getMappedPort(8333)}`,
    region: 'us-east-1',
    bucket,
    accessKey: 'plan-test-access-key',
    secretKey: 'plan-test-secret-key',
    signedUrlTtlSeconds: 300,
  };
  await createBucket(config);
  // Browsers PUT straight to the object store from another origin: the bucket must allow it (see putBucketCors).
  await createObjectStore(config).putBucketCors(['*']);
  return { config, stop: () => stopQuietly(container) };
}

/** PUT /bucket until SeaweedFS accepts it (the volume layer needs a moment after the port opens). */
async function createBucket(config: StorageConfig): Promise<void> {
  const url = `${config.endpoint}/${config.bucket}`;
  const deadline = Date.now() + 90_000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const headers = signRequest(config, { method: 'PUT', url, payloadHash: sha256Hex('') });
      delete headers.host;
      const res = await fetch(url, { method: 'PUT', headers });
      if (res.ok || res.status === 409) return;
      last = `${res.status} ${await res.text()}`;
    } catch (e) {
      last = (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`could not create bucket ${config.bucket}: ${last}`);
}

export interface TestScanner {
  config: ScannerConfig;
  stop(): Promise<void>;
}

/** clamd needs its signature database in memory first (up to a couple of minutes on a cold start). */
export async function startClamav(): Promise<TestScanner> {
  const container = await new GenericContainer('clamav/clamav:stable')
    .withEnvironment({ CLAMAV_NO_FRESHCLAMD: 'true' })
    .withExposedPorts(3310)
    .withStartupTimeout(300_000)
    .start();
  const config: ScannerConfig = {
    host: container.getHost(),
    port: container.getMappedPort(3310),
    timeoutMs: 60_000,
  };
  const scanner = createClamavScanner(config);
  const deadline = Date.now() + 240_000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      await scanner.ping();
      return { config, stop: () => stopQuietly(container) };
    } catch (e) {
      last = (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  await stopQuietly(container);
  throw new Error(`clamd did not become ready: ${last}`);
}

async function stopQuietly(container: StartedTestContainer): Promise<void> {
  await container.stop({ timeout: 5 }).catch(() => undefined);
}

/**
 * The standard anti-malware TEST string (harmless; every engine flags it). Assembled at runtime so that no file
 * in the repository contains it contiguously (workstation antivirus would otherwise quarantine the source).
 */
export function eicarTestFile(): Buffer {
  return Buffer.from(
    ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!', '$H+H*'].join(''),
    'latin1',
  );
}
