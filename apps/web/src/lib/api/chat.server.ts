import 'server-only';
import { cookies } from 'next/headers';
import type { ChatChannelDto, ChatMessagePageDto, ChatTaskSourceDto } from '@plan/validation';
import { internalForwardHeaders } from '../auth/forward.server';
import { getAuthRuntime, readOnlyJar } from '../auth/server';
import { getSession } from '../session';
import { OrgApiError } from './org';
import { httpTransport } from './org.server';
import { makeCall } from './rest';

/** What the chat page needs for its first paint; everything after that goes from the browser through `/rt/chat`. */
export interface ChatServerApi {
  channels(): Promise<ChatChannelDto[]>;
  channel(id: string): Promise<ChatChannelDto>;
  /** The newest messages, or those around `seq`. */
  page(id: string, seq?: number | null): Promise<ChatMessagePageDto>;
  taskSources(taskId: string): Promise<ChatTaskSourceDto[]>;
}

export async function getChatApi(): Promise<ChatServerApi> {
  const session = await getSession();
  if (session.mock) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const { env, store } = getAuthRuntime();
  const data = await store.readSession(readOnlyJar(await cookies()));
  if (!data) throw new OrgApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  const forward = await internalForwardHeaders(env);
  const call = makeCall(httpTransport(env.apiBaseUrl, data.at, session.organization.id, forward));
  return {
    channels: () => call('GET', '/chat/channels'),
    channel: (id) => call('GET', `/chat/channels/${id}`),
    page: (id, seq) => call('GET', `/chat/channels/${id}/messages${seq ? `?around=${seq}` : ''}`),
    taskSources: (id) => call('GET', `/chat/tasks/${id}/messages`),
  };
}
