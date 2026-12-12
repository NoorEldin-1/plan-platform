'use client';

import { useTranslations } from 'next-intl';
import { Badge } from '@plan/ui';
import type { ProjectStatus } from '../../lib/api/projects';
import { STATUS_TONE } from './labels';

export function StatusBadge({ status }: { status: ProjectStatus }) {
  const t = useTranslations('projects.status');
  return (
    <Badge tone={STATUS_TONE[status]} dot data-testid="project-status">
      {t(status)}
    </Badge>
  );
}
