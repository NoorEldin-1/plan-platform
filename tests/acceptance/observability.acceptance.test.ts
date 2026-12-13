import { createLogger as createApiLogger } from '@plan/observability';
import type { TwoOrgsFixture } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger as createWorkerLogger } from '../../apps/worker/src/logger.js';
import { HandlerRegistry } from '../../apps/worker/src/handlers/registry.js';
import { createOutboxProcessor } from '../../apps/worker/src/outbox/processor.js';
import { createPrismaOutboxStore } from '../../apps/worker/src/outbox/store.js';
import { bootWorld, expectOk, type World } from './support/harness.js';
import { routes } from './support/routes.js';

// Observability: one API request and the worker job it causes share a correlation id in their log lines.
let w: World;
let t: TwoOrgsFixture;
const apiLines: Record<string, unknown>[] = [];

beforeAll(async () => {
  const apiLogger = createApiLogger({
    service: 'plan-api',
    destination: { write: (chunk: string) => void apiLines.push(JSON.parse(chunk)) },
  });
  w = await bootWorld({ apiLogger });
  t = await w.freshTenants();
});
afterAll(async () => {
  await w?.close();
});

describe('correlation id across API and worker', () => {
  it('the API request line, the outbox row and the worker handler line carry the same id', async () => {
    const correlationId = `corr-${Date.now().toString(36)}`;
    const res = await w.as(t.orgA.users.owner, t.orgA.id).post(
      routes.invitations(t.orgA.id),
      {
        email: `obs-${Date.now().toString(36)}@invitees.test`,
        roleId: t.orgA.roles.employee.id,
        scope: { type: 'department', id: t.orgA.department.id },
      },
      { headers: { 'x-correlation-id': correlationId } },
    );
    const invitation = expectOk(res, 201);
    expect(res.headers.get('x-correlation-id')).toBe(correlationId);

    // API side: the completion line of this request.
    const requestLine = apiLines.find(
      (l) => l.message === 'request completed' && l.correlationId === correlationId,
    );
    expect(requestLine).toMatchObject({ method: 'POST', status: 201, service: 'plan-api' });

    // The outbox row written by the request keeps the id.
    const event = await w.inOrg(t.orgA.id, (tx) =>
      tx.outboxEvent.findFirstOrThrow({
        where: { eventType: 'invitation.created', resourceId: invitation.id },
      }),
    );
    expect(event.correlationId).toBe(correlationId);

    // Worker side: the real processor over the real store; the handler logs without being told the id.
    const workerLines: string[] = [];
    const logger = createWorkerLogger((line) => workerLines.push(line));
    const registry = new HandlerRegistry().register({
      name: 'observability-probe',
      eventTypes: ['invitation.created'],
      handle: async () => {
        logger.info('handled invitation event');
      },
    });
    const process = createOutboxProcessor({
      store: createPrismaOutboxStore(w.workerDb),
      registry,
      logger,
      maxAttempts: 5,
      backoff: { baseMs: 1000, maxMs: 60_000 },
    });
    expect(
      await process({
        eventId: event.id,
        organizationId: event.organizationId,
        eventType: event.eventType,
        attempt: event.attempts,
      }),
    ).toBe('delivered');
    const handled = workerLines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l.message === 'handled invitation event');
    expect(handled).toMatchObject({ correlationId, service: 'plan-worker' });
    expect(handled?.correlationId).toBe(requestLine?.correlationId);
  });
});
