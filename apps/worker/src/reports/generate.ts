import type { Tx } from '@plan/database';
import type { Principal } from '@plan/permissions';
import {
  loadPrincipal,
  reportToCsv,
  ReportError,
  runReport,
  type ReportParams,
  type ReportResult,
} from '@plan/reports';

/** How long a generated export can be downloaded. */
export const EXPORT_TTL_MS = 7 * 24 * 3_600_000;

export type Generated =
  | { kind: 'ok'; csv: Buffer; result: ReportResult; fileName: string }
  | { kind: 'denied'; reason: 'membership_inactive' | 'access_revoked' | 'scope_not_visible' };

/** Does the principal hold `report.export` on anything at all? (Per project it is decided by the engine's scope.) */
const holdsExport = (p: Principal): boolean =>
  p.membershipType === 'internal' &&
  p.grants.some((g) => (g.role.permissions as readonly string[]).includes('report.export'));

/**
 * One report as a CSV file for `membershipId`, with that member's access evaluated NOW (inside `tx`, the member's
 * tenant transaction): a member who is gone, suspended, lost `report.export` or cannot see the filtered project gets
 * a refusal and no data. This is the only place the worker turns data into a file, for requested exports and
 * scheduled runs alike.
 */
export async function generateReportFile(
  tx: Tx,
  organizationId: string,
  membershipId: string,
  type: string,
  params: ReportParams,
  now: Date,
): Promise<Generated> {
  const principal = await loadPrincipal(tx, organizationId, membershipId);
  if (!principal) return { kind: 'denied', reason: 'membership_inactive' };
  if (!holdsExport(principal)) return { kind: 'denied', reason: 'access_revoked' };
  let result: ReportResult;
  try {
    result = await runReport({
      tx,
      organizationId,
      principal,
      type,
      params,
      permission: 'report.export',
      now,
    });
  } catch (e) {
    if (e instanceof ReportError && e.code === 'project_not_found')
      return { kind: 'denied', reason: 'scope_not_visible' };
    if (e instanceof ReportError && e.code === 'type_forbidden')
      return { kind: 'denied', reason: 'access_revoked' };
    throw e;
  }
  return {
    kind: 'ok',
    csv: Buffer.from(reportToCsv(result), 'utf8'),
    result,
    fileName: `${type}_${result.period.from}_${result.period.to}.csv`,
  };
}
