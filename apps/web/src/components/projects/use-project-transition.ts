'use client';

import { useTranslations } from 'next-intl';
import { useConfirm, type MenuEntry } from '@plan/ui';
import { transitionProjectAction } from '../../app/(shell)/projects/actions';
import type { Project, ProjectStatus } from '../../lib/api/projects';
import { transitionKey } from './labels';
import { useProjectActions } from './use-project-actions';

/** Lifecycle actions for a project the caller may transition (the API's `transitions` already reflects permissions). */
export function useProjectTransition() {
  const t = useTranslations('projects');
  const ts = useTranslations('projects.status');
  const confirm = useConfirm();
  const { exec } = useProjectActions();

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
    p: Pick<Project, 'id' | 'title' | 'status' | 'version' | 'transitions'>,
  ): MenuEntry[] =>
    p.transitions.map((to) => ({
      id: to,
      label: t(`transition.${transitionKey(p.status, to)}`),
      icon: to === 'archived' ? 'folder' : to === 'delivered' ? 'check' : 'refresh',
      danger: to === 'archived',
      onSelect: () => void run(p, to),
    }));

  return { run, entries };
}
