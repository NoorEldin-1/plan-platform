'use client';

import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { Button, Card, EmptyState, useConfirm, useToast } from '@plan/ui';
import { revokeMcpConnectionAction } from '../../app/(shell)/me/connections/actions';
import type { McpConnection } from '../../lib/api/mcp-tokens';
import { friendlyClientName } from '../../lib/mcp-client-name';

/** AI apps the person signed in to Plane with (OAuth), each with a way to cut it. Cutting works at once. */
export function ConnectedAppsCard({ connections }: { connections: McpConnection[] }) {
  const t = useTranslations('mcpServer.apps');
  const tServer = useTranslations('mcpServer');
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const nameOf = (c: McpConnection) =>
    friendlyClientName(c.clientName) ?? tServer('activity.unknownClient');

  async function revoke(c: McpConnection) {
    const ok = await confirm({
      title: t('revokeTitle', { name: nameOf(c) }),
      text: t('revokeText'),
      confirmLabel: t('revoke'),
      danger: true,
    });
    if (!ok) return;
    const r = await revokeMcpConnectionAction(c.id);
    if (r.ok) toast(t('revoked'), { tone: 'green', icon: 'check' });
    else toast(t('revokeFailed'), { tone: 'red', icon: 'alert' });
    router.refresh();
  }

  return (
    <Card title={t('title')} sub={t('sub')} data-testid="mcp-apps">
      {connections.length === 0 ? (
        <EmptyState icon="link" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <ul className="mcp-list">
          {connections.map((c) => (
            <li key={c.id} className="mcp-row" data-testid="mcp-app-row">
              <div className="mcp-row-main">
                <strong dir="auto">{nameOf(c)}</strong>
                <dl className="mcp-meta">
                  <div>
                    <dt>{t('connected')}</dt>
                    <dd>{when(c.firstUsedAt)}</dd>
                  </div>
                  <div>
                    <dt>{tServer('tokens.lastUsed')}</dt>
                    <dd>{when(c.lastUsedAt)}</dd>
                  </div>
                </dl>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void revoke(c)}
                aria-label={t('revokeNamed', { name: nameOf(c) })}
                data-testid="mcp-app-revoke"
              >
                {t('revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
