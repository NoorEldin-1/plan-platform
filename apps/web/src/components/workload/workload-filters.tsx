'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Select } from '../controls';
import { workloadHref, type WorkloadFilters as Filters } from './workload-logic';

interface Option {
  id: string;
  label: string;
}

/** Department and project filters of the workload page; both live in the URL. */
export function WorkloadFilters({
  from,
  to,
  filters,
  departments,
  projects,
}: {
  from: string;
  to: string;
  filters: Filters;
  departments: Option[];
  projects: Option[];
}) {
  const t = useTranslations('workload.filters');
  const router = useRouter();
  const set = (key: keyof Filters, id: string) => {
    const next = { ...filters };
    delete next[key];
    router.push(workloadHref(from, to, id ? { ...next, [key]: id } : next));
  };
  const pick = (key: keyof Filters, options: Option[], label: string, all: string) =>
    options.length > 0 ? (
      <Select
        aria-label={label}
        emptyOption={all}
        value={filters[key] ?? ''}
        options={options.map((o) => ({ value: o.id, label: o.label }))}
        testId={`workload-${key}`}
        onChange={(v) => set(key, v)}
      />
    ) : null;
  return (
    <>
      {pick('departmentId', departments, t('department'), t('allDepartments'))}
      {pick('projectId', projects, t('project'), t('allProjects'))}
    </>
  );
}
