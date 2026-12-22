'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Select } from '../controls';

/** Pick a project, then open its full report or download it as an Excel workbook. */
export function ProjectReportPicker({
  projects,
  initial,
}: {
  projects: { id: string; label: string }[];
  initial?: string | undefined;
}) {
  const t = useTranslations('reports.project');
  const [id, setId] = useState(projects.find((p) => p.id === initial)?.id ?? projects[0]!.id);
  const base = `/projects/${encodeURIComponent(id)}/report`;
  return (
    <div className="rp-project" data-testid="project-report">
      <Select
        aria-label={t('pick')}
        value={id}
        options={projects.map((p) => ({ value: p.id, label: p.label }))}
        testId="project-report-pick"
        onChange={setId}
      />
      <Link className="btn btn-dark" href={base}>
        {t('open')}
      </Link>
      <a className="btn" href={`${base}/xlsx`} download>
        {t('excel')}
      </a>
    </div>
  );
}
