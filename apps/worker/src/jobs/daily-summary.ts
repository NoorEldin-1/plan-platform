import { assertUuid, setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import { channelEnabled } from '@plan/notifications';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

export interface DailySummaryOptions {
  /** Pause between scans. */
  intervalMs: number;
  /** Organizations examined per scan (the discovery function caps it at 500). */
  batchSize: number;
}

export interface DailySummaryDeps {
  db: PrismaClient;
  logger: Logger;
  options: DailySummaryOptions;
  /** Injected by tests; the system clock otherwise. */
  clock?: () => Date;
}

export interface SummaryTickResult {
  /** Organizations the discovery function returned. */
  due: number;
  /** Organizations this run summarized. */
  ran: number;
  /** People who received a summary. */
  notified: number;
  /** Organizations another runner claimed first. */
  skipped: number;
  failed: number;
}

interface DueRow {
  organization_id: string;
  local_date: Date;
}

interface PersonRow {
  user_id: string;
  due_today: number;
  overdue: number;
  blocked: number;
}

/** A run tells at most this many people per organization and day (a guard, not a product limit). */
export const MAX_RECIPIENTS = 5000;
export const SUMMARY_EVENT = 'digest.daily';

const dateOnly = (d: Date): string => d.toISOString().slice(0, 10);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The notification of one person's day: only the parts that are not zero. */
export function summaryCopy(p: Pick<PersonRow, 'due_today' | 'overdue' | 'blocked'>): {
  title: { en: string; ar: string };
  body: { en: string; ar: string };
} {
  const en: string[] = [];
  const ar: string[] = [];
  if (p.due_today > 0) {
    en.push(plural(p.due_today, 'task due today', 'tasks due today'));
    ar.push(`${p.due_today} مهمة تستحق اليوم`);
  }
  if (p.overdue > 0) {
    en.push(`${p.overdue} overdue`);
    ar.push(`${p.overdue} متأخرة`);
  }
  if (p.blocked > 0) {
    en.push(`${p.blocked} blocked`);
    ar.push(`${p.blocked} معطلة`);
  }
  return {
    title: { en: 'Your day', ar: 'يومك' },
    body: { en: en.join(', '), ar: ar.join('، ') },
  };
}

/**
 * Sends each person their daily summary at the organization's "daily summary hour", on the organization's own
 * clock (`tenant_settings.notification_digest_hour`, `organizations.time_zone`).
 *
 * Idempotent and safe with any number of workers:
 *  - discovery (`plan_daily_summary_due`) is a cross-tenant read that returns only organizations whose local hour
 *    has reached their summary hour and that have no ledger row for their local day yet;
 *  - the run is CLAIMED by inserting that ledger row in the organization's own transaction (unique per
 *    organization and local day): the worker that inserts it runs, every other one skips;
 *  - each person's notification is written in their own transaction (recipient context, deduplicated per day), after
 *    their preference for the category is honoured. In-app only: there is no e-mail for the summary yet.
 */
export class DailySummaryJob {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: DailySummaryDeps) {}

  /** One scan. Public so tests and operators can drive it deterministically. */
  async tick(): Promise<SummaryTickResult> {
    const { db, logger, options } = this.deps;
    const now = (this.deps.clock ?? (() => new Date()))();
    const result: SummaryTickResult = { due: 0, ran: 0, notified: 0, skipped: 0, failed: 0 };
    const rows = await db.$queryRaw<DueRow[]>`
      SELECT "organization_id", "local_date"
        FROM plan_daily_summary_due(${now}::timestamptz, ${options.batchSize}::int)`;
    result.due = rows.length;

    for (const row of rows) {
      const ref = { organizationId: row.organization_id, localDate: dateOnly(row.local_date) };
      try {
        const notified = await this.runOrganization(row.organization_id, dateOnly(row.local_date));
        if (notified === null) {
          result.skipped += 1;
          continue;
        }
        result.ran += 1;
        result.notified += notified;
        logger.info('daily summary sent', { ...ref, notified });
      } catch (error) {
        result.failed += 1;
        logger.error('daily summary failed', { ...ref, error: describeError(error) });
      }
    }
    return result;
  }

  /** Null when another runner already owns the day. */
  private async runOrganization(organizationId: string, localDate: string): Promise<number | null> {
    const { db } = this.deps;
    const claimed = await inTenant(
      db,
      organizationId,
      (tx) => tx.$queryRaw<{ id: string }[]>`
        INSERT INTO daily_summary_runs (organization_id, local_date)
        VALUES (${organizationId}::uuid, ${localDate}::date)
        ON CONFLICT (organization_id, local_date) DO NOTHING
        RETURNING id`,
    );
    if (claimed.length === 0) return null;

    const people = await inTenant(
      db,
      organizationId,
      (tx) => tx.$queryRaw<PersonRow[]>`
        SELECT m.user_id,
               count(DISTINCT t.id) FILTER (WHERE t.due_date = ${localDate}::date)::int AS due_today,
               count(DISTINCT t.id) FILTER (WHERE t.due_date < ${localDate}::date)::int AS overdue,
               count(DISTINCT t.id) FILTER (WHERE t.status = 'blocked')::int AS blocked
          FROM task_assignees a
          JOIN tasks t ON t.organization_id = a.organization_id AND t.id = a.task_id
          JOIN memberships m ON m.organization_id = a.organization_id AND m.id = a.membership_id
         WHERE t.deleted_at IS NULL
           AND t.status NOT IN ('completed', 'cancelled')
           AND m.status = 'active'
         GROUP BY m.user_id
        HAVING count(DISTINCT t.id) FILTER (WHERE t.due_date <= ${localDate}::date OR t.status = 'blocked') > 0
         ORDER BY m.user_id
         LIMIT ${MAX_RECIPIENTS}`,
    );

    let notified = 0;
    for (const person of people) {
      try {
        if (await this.notify(organizationId, localDate, person)) notified += 1;
      } catch (error) {
        // One person's failure never stops the others; the ledger says the day was handled.
        this.deps.logger.error('daily summary notification failed', {
          organizationId,
          error: describeError(error),
        });
      }
    }
    await inTenant(
      db,
      organizationId,
      (tx) => tx.$executeRaw`
        UPDATE daily_summary_runs SET recipients = ${notified}::int
         WHERE organization_id = ${organizationId}::uuid AND local_date = ${localDate}::date`,
    );
    return notified;
  }

  /** The recipient's own transaction: tenant AND user context (a notification is visible to its recipient only). */
  private notify(organizationId: string, localDate: string, person: PersonRow): Promise<boolean> {
    const orgId = assertUuid(organizationId, 'organizationId');
    const userId = assertUuid(person.user_id, 'userId');
    return this.deps.db.$transaction(
      async (tx: Tx) => {
        await setTenantContext(tx, { orgId, userId });
        const prefs = await tx.notificationPreference.findMany({
          where: { organizationId: orgId, userId, category: 'deadline' },
          select: { category: true, channel: true, enabled: true },
        });
        if (!channelEnabled('deadline', 'in_app', prefs)) return false;
        const copy = summaryCopy(person);
        const rows = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO notifications
            (organization_id, recipient_user_id, event_type, category, dedup_key, title, body, link, data)
          VALUES (${orgId}::uuid, ${userId}::uuid, ${SUMMARY_EVENT}, 'deadline', ${`daily-summary:${localDate}`},
                  ${JSON.stringify(copy.title)}::jsonb, ${JSON.stringify(copy.body)}::jsonb, '/me/tasks',
                  ${JSON.stringify({
                    date: localDate,
                    dueToday: person.due_today,
                    overdue: person.overdue,
                    blocked: person.blocked,
                  })}::jsonb)
          ON CONFLICT (organization_id, recipient_user_id, dedup_key) DO NOTHING
          RETURNING id`;
        return rows.length > 0;
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.current = this.loop();
  }

  /** Stops scanning and waits for the scan in flight. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.wake?.();
    await this.current;
    this.running = false;
  }

  private async loop(): Promise<void> {
    const { logger, options } = this.deps;
    while (!this.stopping) {
      let delay = options.intervalMs;
      try {
        const r = await this.tick();
        this.consecutiveFailures = 0;
        if (r.due >= options.batchSize && r.ran > 0) delay = 0; // more is waiting
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(60_000, options.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('daily summary scan failed', {
          error: describeError(error),
          retryInMs: delay,
        });
      }
      if (this.stopping) break;
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          this.timer = setTimeout(resolve, delay);
        });
        this.wake = undefined;
      }
    }
  }
}
