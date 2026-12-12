import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { LoadFailed, NoAccess } from '../../../../components/organization/page-state';
import '../../../../components/projects/projects.css';
import { TaskDetailView } from '../../../../components/tasks/task-detail';
import '../../../../components/tasks/tasks.css';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { getTasksApi } from '../../../../lib/api/tasks.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tasks');
  return { title: t('title') };
}

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([getTranslations('tasks'), getSession(), params]);
  if (!hasPermission(session.permissions, 'task.read')) return <NoAccess />;

  const result = await load(async () => {
    const task = await (await getTasksApi()).getTask(id);
    const project = await (await getProjectsApi()).getProject(task.projectId);
    return {
      task,
      members: project.members.map((m) => ({
        membershipId: m.membershipId,
        displayName: m.displayName,
      })),
    };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') {
    return (
      <EmptyState
        icon="checkSquare"
        title={t('notFoundTitle')}
        description={t('notFoundText')}
        action={
          <Link href="/projects" className="btn">
            {t('backToProjects')}
          </Link>
        }
      />
    );
  }
  if (result.kind !== 'ok') return <LoadFailed />;
  const { task, members } = result.data;
  // The key resets local drafts whenever the server data changed (new version, checklist or subtask edits).
  const key = [
    task.version,
    task.checklistItems.map((i) => `${i.id}${i.done}${i.text}`).join(),
    task.subtaskList.length,
  ].join(':');
  return <TaskDetailView key={key} task={task} members={members} />;
}
