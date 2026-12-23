import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { LoadFailed, NoAccess } from '../../../../components/organization/page-state';
import '../../../../components/projects/projects.css';
import { TaskChatSources } from '../../../../components/tasks/task-chat-sources';
import { TaskDetailView } from '../../../../components/tasks/task-detail';
import { TaskDiscussion } from '../../../../components/tasks/task-discussion';
import '../../../../components/tasks/tasks.css';
import { getProceduresApi } from '../../../../lib/api/procedures.server';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { WorkflowPanel } from '../../../../components/tasks/workflow/workflow-panel';
import { getTaskWorkflowApi } from '../../../../lib/api/task-workflow.server';
import { getTasksApi } from '../../../../lib/api/tasks.server';
import { isFeatureOn } from '../../../../lib/feature-flags';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tasks');
  return { title: t('title') };
}

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }, locale] = await Promise.all([
    getTranslations('tasks'),
    getSession(),
    params,
    getLocale(),
  ]);
  if (!hasPermission(session.permissions, 'task.read')) return <NoAccess />;

  const result = await load(async () => {
    // The workflow needs only the task id, so it runs beside the task; the project needs the task's project id and
    // follows it. Three round trips in series became two.
    const [task, workflow] = await Promise.all([
      (await getTasksApi()).getTask(id),
      (await getTaskWorkflowApi()).getWorkflow(id),
    ]);
    const project = await (await getProjectsApi()).getProject(task.projectId);
    // The stages of the project's procedure, for the stage choice in the edit form.
    const stages =
      project.procedure && !session.mock && hasPermission(session.permissions, 'procedure.read')
        ? await (
            await getProceduresApi()
          )
            .getProjectProcedure(project.id)
            .then((p) =>
              p.stages
                .filter((s) => s.kind === 'stage')
                .map((s) => ({
                  value: s.code,
                  label: `${s.code} ${locale === 'ar' && s.nameAr ? s.nameAr : s.name}`,
                })),
            )
            .catch(() => [])
        : [];
    return {
      task,
      workflow,
      stages,
      phases: project.phases.map((p) => ({
        value: p.id,
        label: locale === 'ar' && p.nameAr ? p.nameAr : p.name,
      })),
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
  const { task, members, stages, phases, workflow } = result.data;
  // The key resets local drafts whenever the server data changed (new version, checklist or subtask edits).
  const key = [
    task.version,
    workflow.version,
    workflow.history.length,
    task.checklistItems.map((i) => `${i.id}${i.done}${i.text}`).join(),
    task.subtaskList.length,
  ].join(':');
  return (
    <>
      <TaskDetailView
        key={key}
        task={task}
        members={members}
        stages={stages}
        phases={phases}
        workflow={<WorkflowPanel workflow={workflow} acceptance={task.acceptanceCriteria} />}
      />
      {session.mock || !isFeatureOn('chat', session.featureFlags) ? null : (
        <TaskChatSources taskId={task.id} />
      )}
      <TaskDiscussion taskId={task.id} readOnly={task.readOnly} />
    </>
  );
}
