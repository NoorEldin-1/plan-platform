'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useConfirm, useToast } from '@plan/ui';
import { deleteErrorKey, type FileItem } from '../../lib/api/files';
import { deleteFileAction } from './actions';

/** Asks first, deletes the file, and says why when the API refuses. `onDeleted` refreshes the list. */
export function useDeleteFile(onDeleted: () => void) {
  const t = useTranslations('files.delete');
  const confirm = useConfirm();
  const toast = useToast();
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const remove = async (file: FileItem) => {
    const ok = await confirm({
      title: t('title'),
      text: t('text', { name: file.fileName }),
      confirmLabel: t('confirm'),
      danger: true,
    });
    if (!ok) return;
    setDeletingId(file.id);
    const res = await deleteFileAction(file.id);
    setDeletingId(null);
    // Somebody else deleted it meanwhile: the wish is fulfilled.
    if (res.ok || res.error.code === 'NOT_FOUND') {
      toast(t('done'), { tone: 'green', icon: 'check' });
      onDeleted();
    } else toast(t(`errors.${deleteErrorKey(res.error)}`), { tone: 'red', icon: 'alert' });
  };
  return { remove, deletingId };
}
