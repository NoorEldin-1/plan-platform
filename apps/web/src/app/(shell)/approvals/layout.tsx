import type { ReactNode } from 'react';
import { ApprovalsTabs, type ApprovalsTab } from '../../../components/approvals/approvals-tabs';
import { LiveRefresh } from '../../../components/approvals/live-refresh';
import '../../../components/approvals/approvals.css';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';

/** Section tabs of the approvals area; each tab is shown only to people who can use it (the API still decides). */
export default async function ApprovalsLayout({ children }: { children: ReactNode }) {
  const { permissions } = await getSession();
  const tabs: ApprovalsTab[] = [];
  if (hasPermission(permissions, 'approval.decide')) tabs.push('inbox');
  if (hasPermission(permissions, ['approval.read', 'approval.request'])) tabs.push('mine');
  if (hasPermission(permissions, ['approval.read', 'approval.manage_templates']))
    tabs.push('templates');
  if (
    hasPermission(permissions, [
      'approval.delegate',
      'approval.manage_templates',
      'approval.decide',
    ])
  )
    tabs.push('delegations');
  return (
    <div className="hm-pg ap-area">
      <ApprovalsTabs tabs={tabs} />
      <LiveRefresh />
      {children}
    </div>
  );
}
