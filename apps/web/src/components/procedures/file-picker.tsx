'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Field } from '@plan/ui';
import type { FileItem } from '../../lib/api/files';
import { Select } from '../controls';
import { listFilesAction } from '../files/actions';
import { FileUpload } from '../files/file-upload';
import '../files/files.css';

type Option = Pick<FileItem, 'id' | 'fileName'>;

/** Picks one of the project's files, or uploads a new one into the project and picks it. */
export function FilePicker({
  projectId,
  value,
  current = null,
  onChange,
  error,
  testId,
}: {
  projectId: string;
  value: string;
  /** The file already chosen, shown even when it is not in the project's list (a Studio file). */
  current?: Option | null;
  onChange: (fileId: string) => void;
  error?: string | undefined;
  testId: string;
}) {
  const t = useTranslations('procedures.profile');
  const [files, setFiles] = useState<Option[]>(current ? [current] : []);

  useEffect(() => {
    let live = true;
    void listFilesAction({ resourceType: 'project', resourceId: projectId }).then((res) => {
      if (!live || !res.ok) return;
      const usable = res.data.filter((f) => f.status === 'clean' || f.status === 'uploaded');
      // Keep what is chosen already, or an upload that finished meanwhile.
      setFiles((cur) => [...usable, ...cur.filter((c) => !usable.some((f) => f.id === c.id))]);
    });
    return () => {
      live = false;
    };
  }, [projectId]);

  return (
    <>
      <Field label={t('file')} error={error}>
        <Select
          value={value}
          onChange={onChange}
          options={[
            { value: '', label: t(files.length ? 'chooseFile' : 'noFiles') },
            ...files.map((f) => ({ value: f.id, label: f.fileName })),
          ]}
          testId={`${testId}-file`}
        />
      </Field>
      <FileUpload
        resourceType="project"
        resourceId={projectId}
        label={t('uploadNew')}
        testId={`${testId}-upload`}
        onUploaded={(f) => {
          setFiles((cur) => [f, ...cur.filter((c) => c.id !== f.id)]);
          onChange(f.id);
        }}
      />
    </>
  );
}
