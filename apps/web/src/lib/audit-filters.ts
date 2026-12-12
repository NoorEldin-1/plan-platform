/** Parsing of the audit page / export URL filters into the API query (shared by the page and the export route). */
export interface AuditUrlFilters {
  operation: string;
  resourceType: string;
  from: string;
  to: string;
  cursor: string;
}

type Raw = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseAuditFilters(sp: Raw): AuditUrlFilters {
  const day = (v: string) => (DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : '');
  return {
    operation: one(sp.operation).trim().slice(0, 100),
    resourceType: one(sp.resourceType).trim().slice(0, 100),
    from: day(one(sp.from)),
    to: day(one(sp.to)),
    cursor: one(sp.cursor).slice(0, 512),
  };
}

/** API query parameters: whole days, UTC (`to` is inclusive of its entire day). */
export function auditApiQuery(f: AuditUrlFilters): Record<string, string> {
  return {
    ...(f.operation ? { operation: f.operation } : {}),
    ...(f.resourceType ? { resourceType: f.resourceType } : {}),
    ...(f.from ? { from: `${f.from}T00:00:00.000Z` } : {}),
    ...(f.to ? { to: `${f.to}T23:59:59.999Z` } : {}),
  };
}
