import { Inject, Injectable } from '@nestjs/common';
import type { NonMemberAccess } from '../../auth/auth.guard.js';
import type { ActiveOrganization, AuthenticatedRequest, AuthUser } from '../../auth/auth.types.js';
import {
  isPlatformOperator,
  SUPPORT_ACCESS_CONFIG,
  type SupportAccessConfig,
} from './support-access.config.js';
import { readOnly } from './support-access.errors.js';
import { SupportAccessService } from './support-access.service.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

interface RoutedRequest extends AuthenticatedRequest {
  method?: string;
  originalUrl?: string;
  url?: string;
  /** Express links the response to the request. */
  res?: { statusCode: number; once(event: 'finish' | 'close', listener: () => void): unknown };
}

/** The path without its query string (queries may carry search terms; the audit row keeps the route only). */
const pathOf = (req: RoutedRequest): string =>
  (req.originalUrl ?? req.url ?? '').split('?')[0]?.slice(0, 300) ?? '';

/**
 * `AuthGuard` asks this when the caller is not a member of the requested organization. Only a platform operator
 * holding an active, unexpired grant gets an acting organization, and only for reads: any state-changing request is
 * refused (403 SUPPORT_ACCESS_READ_ONLY). EVERY request made under a grant is audited (`support_access.use`, grant id,
 * method, path, final status), whatever decides its outcome later (permission guard, validation, the handler).
 */
@Injectable()
export class SupportAccessResolver implements NonMemberAccess {
  constructor(
    private readonly service: SupportAccessService,
    @Inject(SUPPORT_ACCESS_CONFIG) private readonly config: SupportAccessConfig,
  ) {}

  async resolve(
    req: RoutedRequest,
    user: AuthUser,
    organizationId: string,
  ): Promise<ActiveOrganization | null> {
    const claims = (req.auth?.identity.claims ?? {}) as Record<string, unknown>;
    if (!isPlatformOperator(claims, this.config.operatorRole)) return null;
    const granted = await this.service.operatorOrganization(user.id, organizationId);
    if (!granted?.supportGrant) return null;
    const method = (req.method ?? 'GET').toUpperCase();
    if (!SAFE_METHODS.has(method)) {
      await this.service.auditUse({
        organizationId,
        userId: user.id,
        grantId: granted.supportGrant.id,
        method,
        path: pathOf(req),
        phase: 'start',
        status: 403,
        outcome: 'denied',
        ...(req.correlationId ? { correlationId: req.correlationId } : {}),
      });
      throw readOnly();
    }
    const audit = {
      organizationId,
      userId: user.id,
      grantId: granted.supportGrant.id,
      method,
      path: pathOf(req),
      ...(req.correlationId ? { correlationId: req.correlationId } : {}),
    };
    // Written before anything is served; if it cannot be written the request is refused (fail closed).
    await this.service.auditUse({ ...audit, phase: 'start', outcome: 'success' });
    let written = false;
    const write = (aborted: boolean): void => {
      if (written) return;
      written = true;
      const status = aborted ? 499 : (req.res?.statusCode ?? 0);
      void this.service.auditUse({
        ...audit,
        phase: 'end',
        status,
        outcome: status < 400 ? 'success' : status === 401 || status === 403 ? 'denied' : 'failure',
      });
    };
    req.res?.once('finish', () => write(false));
    req.res?.once('close', () => write(true));
    return granted;
  }
}
