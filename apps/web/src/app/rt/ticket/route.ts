// The socket ticket lives OUTSIDE `/realtime/`: that prefix belongs to the socket itself, and OpenLiteSpeed, when it
// carries the socket through a WebSocket Proxy entry on `/realtime/` (docs/deployment.md), answers 404 to every plain
// request under it. The client uses only this path. `/realtime/ticket` is kept for deployments without that entry
// (nginx only) and for old tabs; behind the OpenLiteSpeed entry it is NOT reachable.
export { GET } from '../../realtime/ticket/route';

export const dynamic = 'force-dynamic';
