import type { FileItem } from '../../lib/api/files';
import { getCommentsApi } from '../../lib/api/comments.server';
import { getFilesApi } from '../../lib/api/files.server';
import { hasPermission } from '../../lib/permissions';
import { getSession } from '../../lib/session';
import { CommentThread } from '../comments/comment-thread';
import '../comments/comments.css';
import { TaskFiles } from './task-files';

/**
 * Server component under a task's details: its files and its comment thread, first page of each loaded on the
 * server (a failure hands `null` to the client component, which retries). The API already treats a task as a
 * comment and file target; this is where people see and use them. Dev-tools mock sessions render nothing.
 */
export async function TaskDiscussion({ taskId, readOnly }: { taskId: string; readOnly: boolean }) {
  const session = await getSession();
  if (session.mock) return null;
  const canReadFiles = hasPermission(session.permissions, 'file.read');
  const ref = { resourceType: 'task', resourceId: taskId };
  const [comments, files] = await Promise.all([
    getCommentsApi()
      .then((api) => api.listComments(ref))
      .catch(() => null),
    canReadFiles
      ? getFilesApi()
          .then((api) => api.listFiles(ref))
          .catch((): FileItem[] | null => null)
      : Promise.resolve(null),
  ]);
  const canUpload = !readOnly && hasPermission(session.permissions, 'file.upload');
  return (
    <div className="stack" style={{ marginTop: 24 }} data-testid="task-discussion">
      {canReadFiles ? <TaskFiles taskId={taskId} initial={files} canUpload={canUpload} /> : null}
      <CommentThread
        {...ref}
        initial={comments}
        currentUserId={session.user.id}
        readOnly={readOnly}
      />
    </div>
  );
}
