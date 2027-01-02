'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button, Card, useConfirm, useToast } from '@plan/ui';
import { decideMcpApprovalAction } from '../../app/(shell)/me/connections/actions';
import type { McpApproval } from '../../lib/api/mcp-tokens';
import { friendlyClientName } from '../../lib/mcp-client-name';

/**
 * Protected actions an AI app asked for in the person's name (top of `/me/connections`). The person reads what it is
 * and decides here; the app only got a link (`?approval=<id>`), which scrolls to its row. Nothing waiting, nothing
 * shown.
 */
export function ApprovalsCard({
  approvals,
  focus,
}: {
  approvals: McpApproval[];
  /** The request the link names. */
  focus: string | null;
}) {
  const t = useTranslations('mcpServer.approvals');
  const tServer = useTranslations('mcpServer');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [decided, setDecided] = useState<readonly string[]>([]);
  const focused = useRef<HTMLLIElement>(null);

  useEffect(() => {
    focused.current?.scrollIntoView({ block: 'center' });
  }, []);
  // The app asks while this page is open in another tab: coming back shows the new request.
  useEffect(() => {
    const refresh = () => router.refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [router]);

  const waiting = approvals.filter((a) => !decided.includes(a.id));
  const gone = focus !== null && !approvals.some((a) => a.id === focus) && !decided.includes(focus);
  if (waiting.length === 0 && !gone) return null;

  const action = (a: McpApproval) => (t.has(`tools.${a.tool}`) ? t(`tools.${a.tool}`) : a.tool);

  async function decide(a: McpApproval, decision: 'approve' | 'reject') {
    if (busy) return;
    if (decision === 'approve' && a.destructive) {
      const sure = await confirm({
        title: t('confirmTitle', { action: action(a) }),
        text: t('confirmText'),
        confirmLabel: t('approve'),
        danger: true,
      });
      if (!sure) return;
    }
    setBusy(a.id);
    const r = await decideMcpApprovalAction(a.id, decision);
    setBusy(null);
    if (!r.ok) {
      toast(t('failed'), { tone: 'red', icon: 'alert' });
    } else {
      setDecided((ids) => [...ids, a.id]);
      toast(t(decision === 'approve' ? 'approved' : 'rejected'), {
        tone: decision === 'approve' ? 'green' : 'blue',
        icon: 'check',
      });
    }
    router.refresh();
  }

  return (
    <Card title={t('title')} sub={t('sub')} className="mcp-approvals" data-testid="mcp-approvals">
      {gone ? (
        <p className="muted" role="status" data-testid="mcp-approval-gone">
          {t('gone')}
        </p>
      ) : null}
      {waiting.length > 0 ? (
        <ul className="mcp-list">
          {waiting.map((a) => (
            <li
              key={a.id}
              ref={a.id === focus ? focused : undefined}
              className="mcp-row"
              data-testid="mcp-approval-row"
              data-focus={a.id === focus ? 'true' : undefined}
            >
              <div className="mcp-row-main">
                <strong>{action(a)}</strong>
                {a.summary ? (
                  <p className="mcp-approval-summary" dir="auto">
                    {a.summary}
                  </p>
                ) : null}
                <dl className="mcp-meta">
                  <div>
                    <dt>{t('from')}</dt>
                    <dd dir="auto">
                      {friendlyClientName(a.clientName) ?? tServer('activity.unknownClient')}
                    </dd>
                  </div>
                </dl>
                <span className="muted mcp-approval-time" suppressHydrationWarning>
                  {t('expires', {
                    minutes: Math.max(
                      0,
                      Math.floor((Date.parse(a.expiresAt) - Date.now()) / 60_000),
                    ),
                  })}
                </span>
              </div>
              <div className="row wrap">
                <Button
                  size="sm"
                  variant="dark"
                  disabled={busy !== null}
                  onClick={() => void decide(a, 'approve')}
                  aria-label={t('approveNamed', { action: action(a) })}
                  data-testid="mcp-approval-approve"
                >
                  {t('approve')}
                </Button>
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void decide(a, 'reject')}
                  aria-label={t('rejectNamed', { action: action(a) })}
                  data-testid="mcp-approval-reject"
                >
                  {t('reject')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
