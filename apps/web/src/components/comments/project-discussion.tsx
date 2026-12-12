import { getCommentsApi } from '../../lib/api/comments.server';
import { getSession } from '../../lib/session';
import { ActivityFeed } from './activity-feed';
import { CommentThread } from './comment-thread';
import './comments.css';

/**
 * Server component: the comment thread and the activity feed of one project, with the first page of each loaded
 * on the server (a failure just hands `null` to the client component, which retries and shows its own error).
 * Dev-tools mock sessions have no API behind them, so nothing is rendered there.
 */
export async function ProjectDiscussion({
  projectId,
  readOnly,
}: {
  projectId: string;
  readOnly: boolean;
}) {
  const session = await getSession();
  if (session.mock) return null;
  const api = await getCommentsApi().catch(() => null);
  const ref = { resourceType: 'project', resourceId: projectId };
  const [comments, activity] = await Promise.all([
    api?.listComments(ref).catch(() => null) ?? null,
    api?.projectActivity(projectId).catch(() => null) ?? null,
  ]);
  return (
    <div className="stack" style={{ marginTop: 24 }} data-testid="project-discussion">
      <CommentThread
        {...ref}
        initial={comments}
        currentUserId={session.user.id}
        readOnly={readOnly}
      />
      <ActivityFeed projectId={projectId} initial={activity} />
    </div>
  );
}
