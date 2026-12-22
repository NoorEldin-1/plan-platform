'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Select } from '../controls';

export function StudioProjectPicker({
  projects,
  value,
}: {
  projects: { id: string; label: string }[];
  value: string;
}) {
  const t = useTranslations('studioLibrary');
  const router = useRouter();
  return (
    <Select
      aria-label={t('project')}
      value={value}
      options={projects.map((p) => ({ value: p.id, label: p.label }))}
      testId="studio-project"
      onChange={(id) => router.push(`/studio?project=${encodeURIComponent(id)}`)}
    />
  );
}
