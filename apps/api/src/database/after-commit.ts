import { Logger } from '@nestjs/common';
import type { Tx } from '@plan/database';

/**
 * Work that must happen only after a transaction COMMITS (realtime pushes, cache busting). Code running inside
 * the transaction registers it with `afterCommit(tx, fn)`; the transaction runners (`ProjectsService.run`,
 * `ApprovalsService`) call `flushAfterCommit(tx)` once `withTenant` resolved. A rollback, an error, or a retried
 * attempt (a different `tx` object) drops what was registered: nothing is ever run for work that did not commit.
 */
type Callback = () => void | Promise<void>;
const pending = new WeakMap<object, Callback[]>();
const logger = new Logger('AfterCommit');

export function afterCommit(tx: Tx, callback: Callback): void {
  const list = pending.get(tx);
  if (list) list.push(callback);
  else pending.set(tx, [callback]);
}

/** Runs and clears the callbacks of a committed transaction. A failing callback is logged, never thrown. */
export async function flushAfterCommit(tx: Tx | undefined): Promise<void> {
  if (!tx) return;
  const list = pending.get(tx);
  if (!list) return;
  pending.delete(tx);
  for (const callback of list) {
    try {
      await callback();
    } catch (error) {
      logger.warn(`after-commit callback failed: ${String(error)}`);
    }
  }
}
