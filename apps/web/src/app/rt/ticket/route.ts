// The socket ticket lives OUTSIDE `/realtime/`: that prefix belongs to the socket itself, and an edge proxy that
// carries it through a dedicated WebSocket proxy entry (OpenLiteSpeed, docs/deployment.md) answers 404 to every plain
// request under it. `/realtime/ticket` keeps working for pages loaded before this change.
export { GET } from '../../realtime/ticket/route';

export const dynamic = 'force-dynamic';
