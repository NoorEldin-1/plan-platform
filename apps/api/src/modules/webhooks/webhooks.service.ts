import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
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
import { verifySignature } from '../automation/hmac.js';

export const WEBHOOK_ERROR = {
  NOT_FOUND: 'NOT_FOUND',
  PROVIDER_UNKNOWN: 'WEBHOOK_PROVIDER_UNKNOWN',
  SIGNATURE_INVALID: 'WEBHOOK_SIGNATURE_INVALID',
  TIMESTAMP_STALE: 'WEBHOOK_TIMESTAMP_STALE',
  DELIVERY_ID_REQUIRED: 'WEBHOOK_DELIVERY_ID_REQUIRED',
  PAYLOAD_INVALID: 'WEBHOOK_PAYLOAD_INVALID',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DELIVERY_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Unknown hook, disabled hook, another organization's hook and a malformed id are all the same 404. */
const hookNotFound = () =>
  new NotFoundException({ code: WEBHOOK_ERROR.NOT_FOUND, message: 'Webhook not found' });

export interface IncomingWebhook {
  hookId: string;
  body: unknown;
  contentType: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
  deliveryId: string | undefined;
}

export interface WebhookAccepted {
  status: 'accepted' | 'duplicate';
  receiptId: string;
  runs: number;
}

/**
 * Generic incoming webhooks (`webhook_receipts`). The automation provider (`/webhooks/automation/:hookId`) verifies a
 * per-hook HMAC over the raw bytes and the timestamp tolerance BEFORE parsing, persists the receipt (unique per
 * provider + receipt id: a re-delivery is acknowledged but never processed twice), and queues one run per enabled
 * workflow bound to the hook. The payload is untrusted data from then on.
 */
@Injectable()
export class WebhooksService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(AUTOMATION_SECRETS) private readonly secrets: AutomationSecrets | null,
    @Inject(AUTOMATION_FEATURE) private readonly feature: AutomationFeature,
  ) {}

  async receiveAutomation(w: IncomingWebhook, now = new Date()): Promise<WebhookAccepted> {
    if (!UUID.test(w.hookId)) throw hookNotFound();
    const hookId = w.hookId.toLowerCase();
    const found = await this.db.$queryRaw<{ org: string | null }[]>`
      SELECT plan_webhook_hook_org(${hookId}::uuid)::text AS org`;
    const orgId = found[0]?.org;
    if (!orgId) throw hookNotFound();
    if (!(await this.feature.isEnabled(orgId))) throw hookNotFound();
    const secrets = this.secrets;
    if (!secrets) throw secretsUnavailable();

    const raw = Buffer.isBuffer(w.body) ? w.body : Buffer.alloc(0);
    const hook = await inOrg(this.db, orgId, (tx) =>
      tx.webhookHook.findFirst({ where: { id: hookId, organizationId: orgId, enabled: true } }),
    );
    if (!hook) throw hookNotFound();
    let secret: string;
    try {
      secret = secrets.open(hook.secretCiphertext, hookAad(orgId, hookId));
    } catch {
      throw secretsUnavailable();
    }
    const verdict = verifySignature({
      secret,
      timestamp: w.timestamp,
      signature: w.signature,
      body: raw,
      now,
    });
    if (verdict === 'stale')
      throw new UnauthorizedException({
        code: WEBHOOK_ERROR.TIMESTAMP_STALE,
        message: 'The webhook timestamp is outside the accepted window',
      });
    if (verdict !== 'ok')
      throw new UnauthorizedException({
        code: WEBHOOK_ERROR.SIGNATURE_INVALID,
        message: 'The webhook signature is not valid',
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

    const receiptId = `${hookId}:${w.deliveryId}`;
    try {
      return await inOrg(this.db, orgId, async (tx) => {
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
        for (const wf of workflows)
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
            },
          });
        return { status: 'accepted' as const, receiptId, runs: workflows.length };
      });
    } catch (e) {
      if (uniqueViolationText(e) !== null) return { status: 'duplicate', receiptId, runs: 0 };
      throw e;
    }
  }
}
