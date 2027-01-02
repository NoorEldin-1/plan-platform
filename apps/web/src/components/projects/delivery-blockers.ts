import type { DeliveryBlocker } from '../../lib/api/projects';

type Translate = (key: string, values?: Record<string, string | number>) => string;

const KEY: Record<DeliveryBlocker['code'], string> = {
  REQUIRED_DELIVERABLES_OUTSTANDING: 'blocked',
  PROCEDURE_GATES_PENDING: 'gates',
  REQUIRED_STAGES_OPEN: 'stages',
};

/** What is still in the way of "Delivered", one sentence per reason. `t` reads `projects.overview.gate`. */
export function deliveryBlockerTexts(blockers: readonly DeliveryBlocker[], t: Translate): string[] {
  return blockers.flatMap((b) =>
    KEY[b.code] ? [t(KEY[b.code], { count: b.count, codes: (b.codes ?? []).join(', ') })] : [],
  );
}

/** The blockers of a refused delivery (`DELIVERY_GATES_NOT_MET`), from the API's error details. */
export function blockersOf(details: unknown): DeliveryBlocker[] {
  const raw = (details as { blockers?: unknown } | null | undefined)?.blockers;
  return Array.isArray(raw) ? (raw as DeliveryBlocker[]) : [];
}
