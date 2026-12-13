import type { ReactNode } from 'react';
import { MyTabs, type MyTab } from '../../../components/my-work/my-tabs';
import '../../../components/my-work/my-work.css';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';

/** "My workspace": tasks and calendar need task.read; approvals need approval.decide (the API still decides). */
export default async function MeLayout({ children }: { children: ReactNode }) {
  const { permissions } = await getSession();
  const tabs: MyTab[] = [];
  if (hasPermission(permissions, 'task.read')) tabs.push('tasks', 'calendar');
  if (hasPermission(permissions, 'approval.decide')) tabs.push('approvals');
  if (hasPermission(permissions, 'timesheet.log')) tabs.push('time', 'leave');
  if (hasPermission(permissions, 'timesheet.submit')) tabs.push('timesheets');
  return (
    <div className="hm-pg mw-area">
      <MyTabs tabs={tabs} />
      {children}
    </div>
  );
}
