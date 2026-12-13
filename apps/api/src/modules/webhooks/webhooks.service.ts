import { createHash } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from '@plan/database';
import { uniqueViolationText } from '../../common/error.filter.js';
import { DB } from '../../database/database.module.js';
import { inOrg } from '../automation/actions/actions.js';
import {
  AUTOMATION_FEATURE,
  AUTOMATION_SECRETS,
  type AutomationFeature,
  type AutomationSecrets,
} from '../automation/automation.config.js';
import { secretsUnavailable } from '../automation/automation.errors.js';
import { hookAad } from '../automation/automation.service.js';
import { ENGINE_LIMITS } from '../automation/engine/guards.js';
import { readChainMarker, verifySignature } from '../automation/hmac.js';

export const WEBHOOK_ERROR = {
  NOT_FOUND: 'NOT_FOUND',
  PROVIDER_UNKNOWN: 'WEBHOOK_PROVIDER_UNKNOWN',
  RATE_LIMITED: 'RATE_LIMITED',
  INTAKE_CAPPED: 'WEBHOOK_INTAKE_CAPPED',
  TIMESTAMP_STALE: 'WEBHOOK_TIMESTAMP_STALE',
  DELIVERY_ID_REQUIRED: 'WEBHOOK_DELIVERY_ID_REQUIRED',
  PAYLOAD_INVALID: 'WEBHOOK_PAYLOAD_INVALID',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DELIVERY_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Unknown hook, disabled hook, another organization's hook, a malformed id and a request that is not signed with the
 * hook's own secret are all the same 404: without the secret nobody can tell whether a hook exists.
 */
const hookNotFound = () =>
  new NotFoundException({ code: WEBHOOK_ERROR.NOT_FOUND, message: 'Webhook not found' });

/**
 * Every workflow bound to the hook is over its intake cap: nothing is stored (no receipt), so the sender can retry the
 * SAME delivery id later. The controller adds `Retry-After`.
 */
export class WebhookIntakeCappedException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      {
        code: WEBHOOK_ERROR.INTAKE_CAPPED,
        message: 'The workflows of this hook received too many triggers; retry the delivery later',
        details: { retryAfterSeconds },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

export interface IncomingWebhook {
  hookId: string;
  body: unknown;
  contentType: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
  deliveryId: string | undefined;
  /** X-Plan-Chain: loop-prevention marker of a platform run that sent this request (see hmac.ts). */
  chain?: string | undefined;
}

export interface WebhookAccepted {
  status: 'accepted' | 'duplicate';
  receiptId: string;
  runs: number;
}

/**
 * Generic incoming webhooks (`webhook_receipts`). The automation provider (`/webhooks/automation/:hookId`) verifies a
 * per-hook HMAC over the timestamp, the delivery id and the raw bytes BEFORE parsing and before answering anything
 * hook-specific, then the timestamp tolerance; it persists the receipt (unique per provider + receipt id: a
 * re-delivery, or a captured request replayed, is acknowledged but never processed twice) and queues one run per
 * enabled workflow bound to the hook (at most `maxIntakePerMinute` per workflow). The payload is untrusted data from
 * then on.
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(AUTOMATION_SECRETS) private readonly secrets: AutomationSecrets | null,
    @Inject(AUTOMATION_FEATURE) private readonly feature: AutomationFeature,
  ) {}

  async receiveAutomation(w: IncomingWebhook, now = new Date()): Promise<WebhookAccepted> {
    if (!UUID.test(w.hookId)) throw hookNotFound();
    // Without secret storage no hook can be verified: the same 503 for every id, whether a hook exists or not.
    const secrets = this.secrets;
    if (!secrets) throw secretsUnavailable();
    const hookId = w.hookId.toLowerCase();
    const found = await this.db.$queryRaw<{ org: string | null }[]>`
      SELECT plan_webhook_hook_org(${hookId}::uuid)::text AS org`;
    const orgId = found[0]?.org;
    if (!orgId) throw hookNotFound();
    // Automation switched off for the hook's organization: answered exactly like an unknown hook, so an
    // unauthenticated caller learns neither that the hook exists nor the flag state.
    if (!(await this.feature.isEnabled(orgId))) throw hookNotFound();

    const raw = Buffer.isBuffer(w.body) ? w.body : Buffer.alloc(0);
    const hook = await inOrg(this.db, orgId, (tx) =>
      tx.webhookHook.findFirst({ where: { id: hookId, organizationId: orgId, enabled: true } }),
    );
    if (!hook) throw hookNotFound();
    let secret: string;
    try {
      secret = secrets.open(hook.secretCiphertext, hookAad(orgId, hookId));
    } catch (e) {
      // A key that cannot open this hook's secret (rotated away, misconfigured): logged, and to the sender the hook
      // is simply not there.
      this.logger.error(
        `webhook hook secret could not be opened: ${e instanceof Error ? e.name : 'error'}`,
      );
      throw hookNotFound();
    }
    const verdict = verifySignature({
      secret,
      timestamp: w.timestamp,
      signature: w.signature,
      deliveryId: w.deliveryId ?? '',
      body: raw,
      now,
    });
    if (verdict === 'malformed' || verdict === 'mismatch') throw hookNotFound();
    if (verdict === 'stale')
      throw new UnauthorizedException({
        code: WEBHOOK_ERROR.TIMESTAMP_STALE,
        message: 'The webhook timestamp is outside the accepted window',
      });

    // Authentic from here on, but still untrusted content.
    if (!w.deliveryId || !DELIVERY_ID.test(w.deliveryId))
      throw new BadRequestException({
        code: WEBHOOK_ERROR.DELIVERY_ID_REQUIRED,
        message: 'X-Plan-Delivery must identify the delivery',
      });
    if (!/^application\/json\b/i.test(w.contentType ?? ''))
      throw new UnsupportedMediaTypeException({
        code: WEBHOOK_ERROR.UNSUPPORTED_MEDIA_TYPE,
        message: 'Webhook payloads must be application/json',
      });
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      payload = undefined;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      throw new BadRequestException({
        code: WEBHOOK_ERROR.PAYLOAD_INVALID,
        message: 'The webhook payload must be a JSON object',
      });
    const parentCorrelation = readChainMarker(secrets.chainKey, orgId, w.chain);

    const receiptId = `${hookId}:${w.deliveryId}`;
    try {
      return await inOrg(this.db, orgId, async (tx) => {
        const workflows = await tx.workflow.findMany({
          where: {
            organizationId: orgId,
            enabled: true,
            triggerType: 'webhook',
            hookId,
            archivedAt: null,
            currentVersionId: { not: null },
            runAsMembershipId: { not: null },
          },
          select: { id: true, currentVersionId: true, runAsMembershipId: true },
        });
        // Intake cap (about maxIntakePerMinute per workflow; a soft bound under concurrency).
        const open: typeof workflows = [];
        const over: typeof workflows = [];
        for (const wf of workflows) {
          const recent = await tx.workflowRun.count({
            where: {
              organizationId: orgId,
              workflowId: wf.id,
              triggerType: { not: 'intake_capped' },
              createdAt: { gt: new Date(now.getTime() - 60_000) },
            },
          });
          (recent >= ENGINE_LIMITS.maxIntakePerMinute ? over : open).push(wf);
        }
        // Nothing would run: refuse without a receipt, so the same delivery can be retried.
        if (workflows.length > 0 && open.length === 0)
          throw new WebhookIntakeCappedException(60 - now.getUTCSeconds());
        await tx.webhookReceipt.create({
          data: {
            organizationId: orgId,
            provider: 'automation',
            receiptId,
            hookId,
            payloadSha256: createHash('sha256').update(raw).digest('hex'),
            payload: payload as Prisma.InputJsonValue,
            receivedAt: now,
          },
        });
        // A request sent by one of this organization's runs continues that run's chain (loop prevention).
        const parent = parentCorrelation
          ? await tx.workflowRun.findFirst({
              where: { organizationId: orgId, correlationId: parentCorrelation },
              select: {
                id: true,
                workflowId: true,
                depth: true,
                originRunId: true,
                chainWorkflowIds: true,
              },
            })
          : null;
        // Some workflows of the hook are capped: their trigger is counted on the minute's marker run (the executor
        // reports it as plan_automation_runs_total{status="intake_capped"} when it settles the marker).
        for (const wf of over)
          await tx.$executeRaw`SELECT plan_automation_intake_capped(
            ${orgId}::uuid, ${wf.id}::uuid, ${wf.currentVersionId}::uuid, ${wf.runAsMembershipId}::uuid,
            'webhook.received', ${now}::timestamptz)`;
        let runs = 0;
        for (const wf of open) {
          await tx.workflowRun.create({
            data: {
              organizationId: orgId,
              workflowId: wf.id,
              workflowVersionId: wf.currentVersionId!,
              runAsMembershipId: wf.runAsMembershipId!,
              triggerType: 'webhook',
              triggerKey: `webhook:${receiptId}`,
              triggerEventType: 'webhook.received',
              triggerSnapshot: {
                eventType: 'webhook.received',
                resourceId: hookId,
                occurredAt: now.toISOString(),
                payload: payload as Prisma.InputJsonValue,
              },
              ...(parent
                ? {
                    triggerCorrelationId: parentCorrelation,
                    parentRunId: parent.id,
                    originRunId: parent.originRunId ?? parent.id,
                    depth: parent.depth + 1,
                    chainWorkflowIds: [...parent.chainWorkflowIds, parent.workflowId],
                  }
                : {}),
            },
          });
          runs++;
        }
        return { status: 'accepted' as const, receiptId, runs };
      });
    } catch (e) {
      if (uniqueViolationText(e) !== null) return { status: 'duplicate', receiptId, runs: 0 };
      throw e;
    }
  }
}
