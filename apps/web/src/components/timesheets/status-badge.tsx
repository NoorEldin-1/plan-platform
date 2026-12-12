import { useTranslations } from 'next-intl';
import { Badge } from '@plan/ui';
import type { TimesheetStatus } from '../../lib/api/timesheets';

const TONE: Record<TimesheetStatus, 'gray' | 'amber' | 'green' | 'red' | 'blue'> = {
  open: 'gray',
  submitted: 'blue',
  changes_requested: 'amber',
  rejected: 'red',
  approved: 'green',
  reopened: 'amber',
};

export function TimesheetStatusBadge({ status }: { status: TimesheetStatus }) {
  const t = useTranslations('timesheets.status');
  return (
    <Badge tone={TONE[status]} dot>
      {t(status)}
    </Badge>
  );
}
