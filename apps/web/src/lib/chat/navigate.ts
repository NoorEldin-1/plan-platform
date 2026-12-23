/** `/chat/<id>` is the whole state of the screen: a conversation can be linked, and Back works. */
export function openChannel(id: string | null): void {
  const url = id ? `/chat/${id}` : '/chat';
  if (window.location.pathname !== url) window.history.pushState(null, '', url);
}
