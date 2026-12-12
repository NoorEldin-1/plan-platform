import '../../../../components/my-work/my-work.css';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AuditView } from '../../../../components/audit/audit-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getMyWorkApi } from '../../../../lib/api/my-work.server';
import { auditApiQuery, parseAuditFilters } from '../../../../lib/audit-filters';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auditLog');
  return { title: t('title') };
}

/** Mirrors the API constant `AUDIT_EXPORT_MAX_ROWS` (shown in the hint only; the API enforces the cap). */
const EXPORT_MAX = 10_000;

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function AuditPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('auditLog'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  // The API requires audit.read and is the authority; this only avoids a pointless request.
  if (!hasPermission(session.permissions, 'audit.read'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const filters = parseAuditFilters(sp);
  const result = await load(async () =>
    (await getMyWorkApi()).auditLogs({
      limit: 50,
      ...auditApiQuery(filters),
      ...(filters.cursor ? { cursor: filters.cursor } : {}),
    }),
  );
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  return (
    <div className="hm-pg mw-area">
      {head}
      <AuditView
        items={result.data.items}
        nextCursor={result.data.nextCursor}
        filters={{
          operation: filters.operation,
          resourceType: filters.resourceType,
          from: filters.from,
          to: filters.to,
        }}
        hasCursor={Boolean(filters.cursor)}
        canExport={hasPermission(session.permissions, 'audit.export')}
        exportMax={EXPORT_MAX}
      />
    </div>
  );
}
