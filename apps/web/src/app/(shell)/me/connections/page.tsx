import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import '../../../../components/mcp/connections.css';
import { ApprovalsCard } from '../../../../components/mcp/approvals-card';
import { ConnectionsView } from '../../../../components/mcp/connections-view';
import { LoadFailed, PageHead } from '../../../../components/organization/page-state';
import { getMcpTokensApi, mcpServerUrl } from '../../../../lib/api/mcp-tokens.server';
import { requireFeatureOr404 } from '../../../../lib/feature-guard';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('mcpServer');
  return { title: t('title') };
}

/** Connect Claude and other MCP clients to Plane, and manage the caller's personal access tokens (flag `mcp.server`). */
export default async function ConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ approval?: string | string[] }>;
}) {
  await requireFeatureOr404('mcp.server');
  const [t, session] = await Promise.all([getTranslations('mcpServer'), getSession()]);
  const { approval } = await searchParams;
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  const result = session.mock
    ? ({ kind: 'error' } as const)
    : await load(async () => {
        const api = await getMcpTokensApi();
        const [approvals, connections, tokens, activity, url] = await Promise.all([
          api.approvals(),
          api.connections(),
          api.list(),
          api.activity(),
          mcpServerUrl(),
        ]);
        return { approvals, connections, tokens, activity, url };
      });
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  return (
    <>
      {head}
      <ApprovalsCard
        approvals={result.data.approvals}
        focus={typeof approval === 'string' ? approval : null}
      />
      <ConnectionsView
        url={result.data.url}
        connections={result.data.connections}
        tokens={result.data.tokens}
        activity={result.data.activity}
      />
    </>
  );
}
