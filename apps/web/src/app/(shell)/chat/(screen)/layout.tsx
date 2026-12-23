import type { ReactNode } from 'react';
import { ChatScreen, type ChatInitial } from '../../../../components/chat/chat-screen';
import { LoadFailed, NoAccess } from '../../../../components/organization/page-state';
import { getChatApi } from '../../../../lib/api/chat.server';
import { readSeq } from '../../../../lib/chat/navigate';
import { requestUrl } from '../../../../lib/request-url';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

/**
 * The built-in chat. The server sends the list and the newest messages of one conversation, so the first paint is the
 * real screen; from then on conversations switch in the browser without a request for a page.
 *
 * It is drawn by the layout and not by the page: the address of a conversation is a parameter of the page, so with
 * every refresh (a renewed session, another language) the page would be a new one and the screen would start again.
 */
export default async function ChatScreenLayout({ children }: { children: ReactNode }) {
  const [url, session] = await Promise.all([requestUrl(), getSession()]);
  // A link to one message starts with the messages around it.
  const seq = readSeq(url.searchParams.get('m'));
  const asked = url.pathname.split('/')[2]?.toLowerCase();
  const data = await load(async (): Promise<ChatInitial> => {
    const api = await getChatApi();
    const channels = await api.channels();
    const id = asked || (channels.find((c) => c.kind === 'org')?.id ?? channels[0]?.id);
    if (!id) return { channels };
    const listed = channels.find((c) => c.id === id);
    const one = listed ? { kind: 'ok' as const, data: listed } : await load(() => api.channel(id));
    // Not theirs (or gone): the list still works, the browser explains the missing conversation.
    if (one.kind !== 'ok') return { channels };
    // The position is read before the messages: what happens in between is replayed, never lost.
    const page = await load(() => api.page(id, seq));
    return {
      channels,
      ...(listed ? {} : { preview: one.data }),
      ...(page.kind === 'ok'
        ? {
            page: { id, page: page.data, lastChange: one.data.lastChange, ...(seq ? { seq } : {}) },
          }
        : {}),
    };
  });
  if (data.kind !== 'ok') return data.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />;
  return (
    <>
      <ChatScreen
        organizationId={session.organization.id}
        me={{ userId: session.user.id, displayName: session.user.name }}
        initial={data.data}
      />
      {children}
    </>
  );
}
