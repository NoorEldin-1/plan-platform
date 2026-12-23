import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Card, Icon } from '@plan/ui';
import { getChatApi } from '../../lib/api/chat.server';

/** Where the task came from: the chat messages it was made from, for people who can read that conversation. */
export async function TaskChatSources({ taskId }: { taskId: string }) {
  const sources = await getChatApi()
    .then((api) => api.taskSources(taskId))
    .catch(() => []);
  if (!sources.length) return null;
  const t = await getTranslations('tasks');
  return (
    <Card title={t('fromChat')} style={{ marginTop: 24 }} data-testid="task-chat-sources">
      <ul className="tk-sources">
        {sources.map((s) => (
          <li key={s.messageId}>
            <Link href={`/chat/${s.channelId}?m=${s.seq}`}>
              <Icon name="message" size={16} />
              <span>
                <bdi className="tk-source-who">{s.author.displayName}</bdi>
                <span dir="auto">{s.text ?? t('fromChatFile')}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
