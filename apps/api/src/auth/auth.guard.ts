import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TokenVerificationError, type JwtVerifier } from '@plan/auth';
import { assertUuid } from '@plan/database';
import {
  AUTH_ERROR,
  orgInvalid,
  orgRequired,
  providerUnavailable,
  unauthenticated,
} from './auth.errors.js';
import type { ActiveOrganization, AuthenticatedRequest, AuthUser } from './auth.types.js';
import { isMcpClientToken } from './client-audience.js';
import { ACCESS_MODE_KEY, type AccessMode } from './decorators.js';
import { IdentityService } from './identity.service.js';
import { MembershipService } from './membership.service.js';

export const JWT_VERIFIER = Symbol.for('plan:jwt-verifier');
/** Optional hook (support-access module, task 4.8a): the acting organization of a non-member, or `null`. */
export const NON_MEMBER_ACCESS = Symbol.for('plan:non-member-access');

export interface NonMemberAccess {
  resolve(
    req: AuthenticatedRequest & HeaderBag & { method?: string },
    user: AuthUser,
    organizationId: string,
  ): Promise<ActiveOrganization | null>;
}
export const ORG_HEADER = 'x-org-id';

export interface HeaderBag {
  headers: Record<string, string | string[] | undefined>;
}

/** `Authorization: Bearer <token>` with exactly one space and one header value; anything else is "no credentials". */
export function extractBearerToken(req: HeaderBag): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  return match?.[1];
}

/**
 * Global authentication + organization guard. Authentication is the DEFAULT for
 * every route; opt out with `@Public()` (no auth) or `@IdentityOnly()` (no org).
 *
 *  1. Bearer token -> verified identity (signature, iss, aud, exp/nbf, alg allowlist). 401 otherwise, and for a
 *     token issued to an AI app (`plan-mcp`): that one opens the MCP endpoint only.
 *  2. Identity -> `users` row by (issuer, subject); created on first login.
 *  3. Org-scoped routes: `X-Org-Id` (400 if missing/malformed) -> membership read under the
 *     tenant's RLS context (403 unless an active membership of an active organization).
 *  4. The resulting principal is attached for the permissions guard.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(JWT_VERIFIER) private readonly verifier: JwtVerifier,
    private readonly identities: IdentityService,
    private readonly memberships: MembershipService,
    @Optional() @Inject(NON_MEMBER_ACCESS) private readonly nonMember?: NonMemberAccess,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return false; // sockets/queues get their own guards (later tasks)
    const mode = this.reflector.getAllAndOverride<AccessMode | undefined>(ACCESS_MODE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (mode === 'public') return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest & HeaderBag>();
    const token = extractBearerToken(req);
    if (!token) throw unauthenticated();

    let identity;
    try {
      identity = await this.verifier.verify(token);
    } catch (error) {
      if (error instanceof TokenVerificationError) {
        // Log the reason code only: never the token, never the claims.
        this.logger.warn(`${req.correlationId ?? '-'} token rejected: ${error.code}`);
        throw error.code === 'provider_unavailable'
          ? providerUnavailable()
          : unauthenticated('Invalid access token');
      }
      throw error;
    }

    if (isMcpClientToken(identity)) {
      this.logger.warn(`${req.correlationId ?? '-'} token rejected: issued to an MCP client`);
      throw unauthenticated('Invalid access token');
    }

    const user = await this.identities.resolveUser(identity);
    req.auth = { identity, user };
    if (mode === 'identity') return true;

    const orgId = this.parseOrgHeader(req);
    try {
      req.auth.organization = await this.memberships.loadActiveOrganization(user.id, orgId);
    } catch (error) {
      // Not a member: a platform operator may still act through an active support-access grant.
      const code = (error as { getResponse?(): unknown }).getResponse?.() as
        { code?: unknown } | undefined;
      if (code?.code !== AUTH_ERROR.NOT_A_MEMBER || !this.nonMember) throw error;
      const granted = await this.nonMember.resolve(req, user, orgId);
      if (!granted) throw error;
      req.auth.organization = granted;
    }
    return true;
  }

  private parseOrgHeader(req: HeaderBag): string {
    const raw = req.headers[ORG_HEADER];
    if (raw === undefined) throw orgRequired();
    if (Array.isArray(raw)) throw orgInvalid(); // duplicated header: ambiguous, refuse
    const value = raw.trim();
    if (value === '') throw orgRequired();
    try {
      return assertUuid(value, 'X-Org-Id');
    } catch {
      throw orgInvalid();
    }
  }
}
