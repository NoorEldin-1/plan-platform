import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { TokenVerificationError, type JwtVerifier } from '@plan/auth';
import { assertUuid } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import { Server, type Socket } from 'socket.io';
import { JWT_VERIFIER } from '../auth/auth.guard.js';
import { isMcpClientToken } from '../auth/client-audience.js';
import type { ActiveOrganization } from '../auth/auth.types.js';
import { IdentityService } from '../auth/identity.service.js';
import { MembershipService } from '../auth/membership.service.js';
import { PresenceService } from './presence.service.js';
import { REALTIME_CONFIG, type RealtimeConfig } from './realtime.config.js';
import { RealtimeService } from './realtime.service.js';
import { CLIENT_SUBSCRIBABLE_TYPES, ResourceAuthorizers } from './resource-authorizers.js';

/** Per-socket facts, all derived on the server from the verified token and the membership. */
interface SocketIdentity {
  userId: string;
  displayName: string;
  organizationId: string;
  membershipId: string;
  principal: ActiveOrganization['principal'];
}

/** One subscription of a socket; `rooms` lists what a group subscription joined. */
interface Subscription {
  type: string;
  id: string;
  rooms?: string[];
}

export type SubscribeAck =
  | { ok: true }
  | {
      ok: false;
      code: 'INVALID_REQUEST' | 'UNKNOWN_RESOURCE_TYPE' | 'FORBIDDEN' | 'UNAUTHENTICATED';
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPE = /^[a-z][a-z0-9_]{0,39}$/;

/** Resources whose readers may tell each other that they are writing. */
const TYPING_TYPES: ReadonlySet<string> = new Set(['chat_channel']);
/** One "is writing" per socket in this time; the rest is dropped. */
const TYPING_EVERY_MS = 1500;

/** Sockets checked at the same time when a whole room is re-checked. */
const RECHECK_AT_ONCE = 5;

/** Handshake rejection: `connect_error` on the client with `message` = code and `data.code` = code. */
function handshakeError(
  code: 'UNAUTHENTICATED' | 'ORG_REQUIRED' | 'FORBIDDEN' | 'UNAVAILABLE',
): Error {
  return Object.assign(new Error(code), { data: { code } });
}

/**
 * Socket.IO gateway on the API's HTTP server (path `/realtime`).
 *
 * Authentication: the SAME bearer access token the REST API verifies (`auth: { token, orgId }` in the
 * handshake; never in the URL). The verified identity is mapped to a user and its ACTIVE membership of `orgId`
 * is loaded exactly as `AuthGuard` does for a request, so a token that cannot call the REST API cannot open a
 * socket either.
 *
 * Isolation: a socket belongs to exactly ONE organization. The server joins it to `org:<id>` and
 * `org:<id>:user:<userId>`; clients never name rooms. `subscribe` takes a typed resource of the socket's own
 * organization and is answered by a registered authorizer (deny by default). Membership is re-checked on every
 * subscribe, at once when somebody's access changes, and periodically; the socket also ends when its token expires (the client reconnects with a fresh
 * one).
 */
@Injectable()
export class RealtimeGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeGateway.name);
  private io: Server | undefined;
  /** Rooms being re-checked now; `true` when they were asked for again meanwhile. */
  private readonly rechecking = new Map<string, boolean>();

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly realtime: RealtimeService,
    private readonly authorizers: ResourceAuthorizers,
    private readonly presence: PresenceService,
    private readonly identities: IdentityService,
    private readonly memberships: MembershipService,
    @Inject(JWT_VERIFIER) private readonly verifier: JwtVerifier,
    @Inject(REALTIME_CONFIG) private readonly config: RealtimeConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const httpServer = this.adapterHost.httpAdapter?.getHttpServer();
    if (!httpServer) {
      this.logger.warn('no HTTP server: realtime gateway disabled');
      return;
    }
    const io = new Server(httpServer, {
      path: this.config.path,
      serveClient: false,
      cors: { origin: this.config.allowedOrigins, credentials: false },
      // The handshake carries a token: refuse oversized frames and anything but our two transports.
      maxHttpBufferSize: 16 * 1024,
      transports: ['websocket', 'polling'],
    });
    this.io = io;
    io.use((socket, next) => {
      this.authenticate(socket).then(
        () => next(),
        (error: unknown) => next(error instanceof Error ? error : handshakeError('UNAVAILABLE')),
      );
    });
    io.on('connection', (socket) => void this.onConnection(socket));
    this.realtime.onRevalidate((room) => void this.recheckRoom(room));
    await this.realtime.bind(io);
  }

  private async authenticate(socket: Socket): Promise<void> {
    const auth = (socket.handshake.auth ?? {}) as Record<string, unknown>;
    const token = typeof auth.token === 'string' ? auth.token : '';
    if (!token || token.length > 8192) throw handshakeError('UNAUTHENTICATED');
    if (typeof auth.orgId !== 'string') throw handshakeError('ORG_REQUIRED');
    let orgId: string;
    try {
      orgId = assertUuid(auth.orgId.trim(), 'orgId');
    } catch {
      throw handshakeError('ORG_REQUIRED');
    }

    let identity;
    try {
      identity = await this.verifier.verify(token);
    } catch (error) {
      if (error instanceof TokenVerificationError) {
        throw handshakeError(
          error.code === 'provider_unavailable' ? 'UNAVAILABLE' : 'UNAUTHENTICATED',
        );
      }
      throw handshakeError('UNAVAILABLE');
    }
    if (isMcpClientToken(identity)) throw handshakeError('UNAUTHENTICATED');
    const user = await this.identities.resolveUser(identity);
    let org: ActiveOrganization;
    try {
      org = await this.memberships.loadActiveOrganization(user.id, orgId);
    } catch (error) {
      // 403 for "not a member", "suspended" and "organization unavailable" alike.
      throw error instanceof HttpException && error.getStatus() === 403
        ? handshakeError('FORBIDDEN')
        : handshakeError('UNAVAILABLE');
    }
    const who: SocketIdentity = {
      userId: user.id,
      displayName: user.displayName,
      organizationId: org.organizationId,
      membershipId: org.membershipId,
      principal: org.principal,
    };
    socket.data = {
      ...who,
      exp: typeof identity.claims.exp === 'number' ? identity.claims.exp : undefined,
    };
  }

  private async onConnection(socket: Socket): Promise<void> {
    const who = socket.data as SocketIdentity & { exp?: number };
    // An external client never joins the organization-wide room: whatever is broadcast there is staff business.
    const client = who.principal.membershipType === 'client';
    await socket.join(
      client
        ? [realtimeRooms.user(who.organizationId, who.userId)]
        : [
            realtimeRooms.org(who.organizationId),
            realtimeRooms.user(who.organizationId, who.userId),
          ],
    );
    socket.data.subscriptions = new Map<string, Subscription>();
    await this.enforceSocketLimit(who, socket);

    // End the socket when its token expires; the client reconnects with a fresh token.
    const timers: NodeJS.Timeout[] = [];
    if (who.exp !== undefined) {
      const ms = Math.max(0, who.exp * 1000 - Date.now());
      timers.push(setTimeout(() => socket.disconnect(true), Math.min(ms, 2 ** 31 - 1)).unref());
    }
    // Access changes are applied at once (RealtimeService.disconnectUser, revalidateUser); this is the backstop.
    timers.push(
      setInterval(
        () => void this.recheck(socket, who),
        this.config.revalidateSeconds * 1000,
      ).unref(),
    );
    // Gone while the rooms were being joined: its `disconnect` event has already passed.
    const here = !client && socket.connected;
    if (here) this.presence.connected(who.organizationId, who.userId);
    socket.on('disconnect', () => {
      timers.forEach((t) => clearTimeout(t));
      if (here) this.presence.disconnected(who.organizationId, who.userId);
    });

    socket.on('subscribe', (request: unknown, ack?: (r: SubscribeAck) => void) => {
      void this.subscribe(socket, who, request, true).then((r) => ack?.(r));
    });
    socket.on('unsubscribe', (request: unknown, ack?: (r: SubscribeAck) => void) => {
      void this.subscribe(socket, who, request, false).then((r) => ack?.(r));
    });
    socket.on('typing', (request: unknown) => this.typing(socket, who, request));
  }

  /** Is the person still an active member, and may they still listen to everything this socket listens to? */
  private async recheck(socket: Socket, who: SocketIdentity): Promise<void> {
    try {
      const org = await this.memberships.loadActiveOrganization(who.userId, who.organizationId);
      const was = who.principal.membershipType;
      if (org.principal.membershipType !== was) {
        // Staff became a client or the other way round: other rooms apply, a new connection joins them.
        socket.disconnect(true);
        return;
      }
      await this.revalidateSubscriptions(socket, who, org);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 403) socket.disconnect(true);
    }
  }

  /**
   * Re-checks this instance's sockets of a room, a few at a time (a role edit asks for the whole organization). A
   * request that arrives while the room is being checked runs it once more, so no change is missed.
   */
  private async recheckRoom(room: string): Promise<void> {
    if (this.rechecking.has(room)) {
      this.rechecking.set(room, true);
      return;
    }
    do {
      this.rechecking.set(room, false);
      const ids = [...(this.io?.sockets.adapter.rooms.get(room) ?? [])];
      const next = async (): Promise<void> => {
        for (let id = ids.pop(); id !== undefined; id = ids.pop()) {
          const socket = this.io?.sockets.sockets.get(id);
          // No subscriptions yet: still joining, its first subscribe checks everything.
          if (socket?.data.subscriptions)
            await this.recheck(socket, socket.data as SocketIdentity).catch(() => undefined);
        }
      };
      await Promise.all(Array.from({ length: RECHECK_AT_ONCE }, next));
    } while (this.rechecking.get(room));
    this.rechecking.delete(room);
  }

  /** Passes "is writing" on to a room this socket is already in: being in it is the authorization. Never stored. */
  private typing(socket: Socket, who: SocketIdentity, request: unknown): void {
    const r = request as { type?: unknown; id?: unknown; thread?: unknown } | null;
    if (typeof r !== 'object' || r === null) return;
    if (typeof r.type !== 'string' || !TYPING_TYPES.has(r.type)) return;
    if (typeof r.id !== 'string' || !UUID.test(r.id)) return;
    const thread = typeof r.thread === 'string' && UUID.test(r.thread) ? r.thread : null;
    const room = realtimeRooms.resource(who.organizationId, r.type, r.id);
    if (!socket.rooms.has(room)) return;
    const now = Date.now();
    if (now - ((socket.data.typedAt as number | undefined) ?? 0) < TYPING_EVERY_MS) return;
    socket.data.typedAt = now;
    this.realtime
      .publish(room, 'resource.typing', {
        type: r.type,
        id: r.id.toLowerCase(),
        thread,
        user: { userId: who.userId, displayName: who.displayName },
      })
      .catch((e: Error) => this.logger.warn(`typing push failed: ${e.message}`));
  }

  private async enforceSocketLimit(who: SocketIdentity, current: Socket): Promise<void> {
    const sockets = await this.io!.in(
      realtimeRooms.user(who.organizationId, who.userId),
    ).fetchSockets();
    const extra = sockets.length - this.config.maxSocketsPerUser;
    if (extra > 0) {
      for (const s of sockets.filter((s) => s.id !== current.id).slice(0, extra))
        s.disconnect(true);
    }
  }

  private async subscribe(
    socket: Socket,
    who: SocketIdentity,
    request: unknown,
    join: boolean,
  ): Promise<SubscribeAck> {
    const r = request as { type?: unknown; id?: unknown } | null;
    if (
      typeof r !== 'object' ||
      r === null ||
      typeof r.type !== 'string' ||
      !TYPE.test(r.type) ||
      typeof r.id !== 'string' ||
      !UUID.test(r.id)
    ) {
      return { ok: false, code: 'INVALID_REQUEST' };
    }
    // An external client may only listen to the portal, whatever the authorizers of other types would say.
    if (
      join &&
      who.principal.membershipType === 'client' &&
      !CLIENT_SUBSCRIBABLE_TYPES.has(r.type)
    ) {
      return { ok: false, code: 'FORBIDDEN' };
    }
    // ALWAYS the socket's own organization: there is no way to ask for another one.
    const room = realtimeRooms.resource(who.organizationId, r.type, r.id);
    const subscriptions = socket.data.subscriptions as Map<string, Subscription>;
    const group = this.authorizers.getGroup(r.type);
    if (!join) {
      for (const member of subscriptions.get(room)?.rooms ?? []) await socket.leave(member);
      await socket.leave(room);
      subscriptions.delete(room);
      return { ok: true };
    }
    const authorizer = this.authorizers.get(r.type);
    if (!authorizer && !group) return { ok: false, code: 'UNKNOWN_RESOURCE_TYPE' };
    let org: ActiveOrganization;
    try {
      org = await this.memberships.loadActiveOrganization(who.userId, who.organizationId);
    } catch {
      socket.disconnect(true);
      return { ok: false, code: 'UNAUTHENTICATED' };
    }
    let allowed = false;
    const ctx = {
      userId: who.userId,
      organizationId: who.organizationId,
      membershipId: org.membershipId,
      principal: org.principal,
      type: r.type,
      resourceId: r.id.toLowerCase(),
    };
    try {
      if (group) {
        const members = await group(ctx);
        if (!members) return { ok: false, code: 'FORBIDDEN' };
        await this.applyGroup(socket, who, room, { type: r.type, id: ctx.resourceId }, members);
        return { ok: true };
      }
      allowed = await authorizer!(ctx);
    } catch (error) {
      this.logger.warn(`authorizer for ${r.type} failed: ${(error as Error).message}`);
    }
    if (!allowed) return { ok: false, code: 'FORBIDDEN' };
    await socket.join(room);
    subscriptions.set(room, { type: r.type, id: r.id.toLowerCase() });
    return { ok: true };
  }

  /** Joins the rooms a group subscription stands for now and leaves those it no longer does. */
  private async applyGroup(
    socket: Socket,
    who: SocketIdentity,
    key: string,
    sub: { type: string; id: string },
    members: readonly { type: string; id: string }[],
  ): Promise<void> {
    const subscriptions = socket.data.subscriptions as Map<string, Subscription>;
    const rooms = members.map((m) => realtimeRooms.resource(who.organizationId, m.type, m.id));
    const keep = new Set(rooms);
    for (const old of subscriptions.get(key)?.rooms ?? [])
      if (!keep.has(old) && !subscriptions.has(old)) await socket.leave(old);
    if (rooms.length) await socket.join(rooms);
    subscriptions.set(key, { ...sub, rooms });
  }

  /**
   * Subscriptions are re-authorized on every check: a revoked portal access, a removed project member or a changed
   * role ends the live feed.
   */
  private async revalidateSubscriptions(
    socket: Socket,
    who: SocketIdentity,
    org: ActiveOrganization,
  ): Promise<void> {
    const subscriptions = socket.data.subscriptions as Map<string, Subscription>;
    for (const [room, sub] of [...subscriptions]) {
      const group = this.authorizers.getGroup(sub.type);
      if (group) {
        const members = await group({
          userId: who.userId,
          organizationId: who.organizationId,
          membershipId: org.membershipId,
          principal: org.principal,
          type: sub.type,
          resourceId: sub.id,
        }).catch(() => null);
        await this.applyGroup(socket, who, room, sub, members ?? []);
        continue;
      }
      const authorizer = this.authorizers.get(sub.type);
      let allowed: boolean;
      try {
        allowed =
          (await authorizer?.({
            userId: who.userId,
            organizationId: who.organizationId,
            membershipId: org.membershipId,
            principal: org.principal,
            type: sub.type,
            resourceId: sub.id,
          })) ?? false;
      } catch {
        allowed = false;
      }
      if (!allowed) {
        await socket.leave(room);
        subscriptions.delete(room);
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.io?.close();
  }
}
