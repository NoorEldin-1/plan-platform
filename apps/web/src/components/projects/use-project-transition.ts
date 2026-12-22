'use client';

import { useTranslations } from 'next-intl';
import { useConfirm, type IconName, type MenuEntry } from '@plan/ui';
import { useRouter } from 'next/navigation';
import { deleteProjectAction, transitionProjectAction } from '../../app/(shell)/projects/actions';
import type { Project, ProjectStatus } from '../../lib/api/projects';
import { transitionKey } from './labels';
import { useProjectActions } from './use-project-actions';

/** Lifecycle actions for a project the caller may transition (the API's `transitions` already reflects permissions). */
export function useProjectTransition() {
  const t = useTranslations('projects');
  const ts = useTranslations('projects.status');
  const confirm = useConfirm();
  const { exec } = useProjectActions();
  const router = useRouter();

  /** Deleting hides the project from everyone: the person types its code first. */
  async function remove(p: Pick<Project, 'id' | 'title' | 'code'>) {
    const ok = await confirm({
      title: t('delete.confirmTitle', { name: p.title }),
      text: t('delete.confirmText'),
      confirmLabel: t('delete.action'),
      danger: true,
      typedWord: p.code,
    });
    if (!ok) return;
    const res = await exec(deleteProjectAction(p.id), t('delete.done', { code: p.code }));
    if (res.ok) router.push('/projects');
  }

  async function run(p: Pick<Project, 'id' | 'title' | 'status' | 'version'>, to: ProjectStatus) {
    const action = t(`transition.${transitionKey(p.status, to)}`);
    const text =
      to === 'archived'
        ? t('transition.archiveText')
        : p.status === 'archived'
          ? t('transition.restoreText')
          : t('transition.confirmText', { status: ts(to) });
    const ok = await confirm({
      title: t('transition.confirmTitle', { action, name: p.title }),
      text,
      confirmLabel: action,
      danger: to === 'archived',
    });
    if (!ok) return;
    await exec(
      transitionProjectAction(p.id, { to, expectedVersion: p.version }),
      t('transition.done', { status: ts(to) }),
    );
  }

  const entries = (
    p: Pick<
      Project,
      'id' | 'title' | 'code' | 'status' | 'version' | 'transitions' | 'capabilities'
    >,
  ): MenuEntry[] => [
    ...p.transitions.map((to) => ({
      id: to,
      label: t(`transition.${transitionKey(p.status, to)}`),
      icon: (to === 'archived' ? 'folder' : to === 'delivered' ? 'check' : 'refresh') as IconName,
      danger: to === 'archived',
      onSelect: () => void run(p, to),
    })),
    ...(p.capabilities.archive
      ? [
          {
            id: 'delete',
            label: t('delete.action'),
            icon: 'trash' as IconName,
            danger: true,
            onSelect: () => void remove(p),
          },
        ]
      : []),
  ];

  return { run, remove, entries };
}
