import { redirect } from 'next/navigation';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';

export default async function ApprovalsIndex() {
  const { permissions } = await getSession();
  redirect(hasPermission(permissions, 'approval.decide') ? '/approvals/inbox' : '/approvals/mine');
}
