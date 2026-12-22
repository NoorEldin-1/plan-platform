'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Input } from '@plan/ui';
import { Select } from '../controls';
import type { Option } from './goal-forms';

export interface GoalFilterValues {
  status: string;
  departmentId: string;
  q: string;
}

/** Status, department and text filters; all of them live in the URL. */
export function GoalFilters({
  values,
  departments,
}: {
  values: GoalFilterValues;
  departments: Option[];
}) {
  const t = useTranslations('goals');
  const router = useRouter();
  const [q, setQ] = useState(values.q);
  const go = (change: Partial<GoalFilterValues>) => {
    const next = Object.entries({ ...values, q: q.trim(), ...change }).filter(([, v]) => v !== '');
    router.push(`/goals?${new URLSearchParams(next).toString()}`);
  };
  return (
    <form
      className="gl-filters"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go({});
      }}
    >
      <Input
        type="search"
        aria-label={t('search')}
        placeholder={t('search')}
        maxLength={120}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <Select
        aria-label={t('statusFilter')}
        emptyOption={t('openGoals')}
        value={values.status}
        testId="goal-status"
        options={(['active', 'draft', 'closed', 'all'] as const).map((s) => ({
          value: s,
          label: s === 'all' ? t('allGoals') : t(`status.${s}`),
        }))}
        onChange={(status) => go({ status })}
      />
      {departments.length > 0 ? (
        <Select
          aria-label={t('fields.department')}
          emptyOption={t('allDepartments')}
          value={values.departmentId}
          options={departments.map((d) => ({ value: d.id, label: d.label }))}
          onChange={(departmentId) => go({ departmentId })}
        />
      ) : null}
    </form>
  );
}
