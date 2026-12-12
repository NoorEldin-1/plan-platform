import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

/** A real Valkey (the same image as the dev stack) for integration tests; call `stop()` in afterAll. */
export async function startValkey(): Promise<{ url: string; stop(): Promise<void> }> {
  const container: StartedTestContainer = await new GenericContainer('valkey/valkey:8')
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
    .start();
  return {
    url: `redis://${container.getHost()}:${container.getMappedPort(6379)}`,
    stop: async () => {
      await container.stop().catch(() => undefined);
    },
  };
}
