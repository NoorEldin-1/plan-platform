import { Inject, Injectable, Logger } from '@nestjs/common';
import type { VerifiedIdentity } from '@plan/auth';
import type { PrismaClient } from '@plan/database';
import { DB } from '../database/database.module.js';
import { identityIncomplete } from './auth.errors.js';
import type { AuthUser } from './auth.types.js';

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  return (
    e?.code === 'P2002' ||
    (typeof e?.message === 'string' && e.message.includes('Unique constraint'))
  );
}

const toAuthUser = (u: {
  id: string;
  email: string;
  displayName: string;
  locale: string;
}): AuthUser => ({
  id: u.id,
  email: u.email,
  displayName: u.displayName,
  locale: u.locale,
});

/**
 * Maps a verified OIDC identity to a Plane `users` row.
 *
 * 1. Exact match on (issuer, subject): the normal path.
 * 2. First login of a pre-provisioned person (seed data, later invitations): link by
 *    e-mail, but ONLY when ALL of these hold:
 *      - the IdP says the e-mail is verified (`email_verified === true`),
 *      - the row belongs to the same issuer,
 *      - the row is still provisional, i.e. its stored subject equals its own id
 *        (the convention for rows created before any login),
 *      - exactly one such row exists.
 *    The subject is then bound atomically (compare-and-set), so a row can be claimed
 *    once and a second IdP account with the same e-mail cannot take it over.
 * 3. Otherwise a new user is created (without any membership, hence without access).
 *
 * Identity alone never grants access to an organization; memberships do.
 */
@Injectable()
export class IdentityService {
  private readonly logger = new Logger(IdentityService.name);

  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  async resolveUser(identity: VerifiedIdentity): Promise<AuthUser> {
    const existing = await this.findBySubject(identity);
    if (existing) return toAuthUser(existing);

    const email = identity.email?.trim().toLowerCase();
    if (!email) throw identityIncomplete();

    if (identity.emailVerified) {
      const linked = await this.linkProvisional(identity, email);
      if (linked) return toAuthUser(linked);
    }

    try {
      const created = await this.db.user.create({
        data: {
          oidcIssuer: identity.issuer,
          oidcSubject: identity.subject,
          email,
          displayName: identity.name?.trim() || email.split('@')[0] || email,
        },
      });
      this.logger.log(`created user ${created.id} on first login`);
      return toAuthUser(created);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Lost a first-login race with a parallel request for the same subject.
      const winner = await this.findBySubject(identity);
      if (winner) return toAuthUser(winner);
      throw error;
    }
  }

  private findBySubject(identity: VerifiedIdentity) {
    return this.db.user.findUnique({
      where: {
        oidcIssuer_oidcSubject: { oidcIssuer: identity.issuer, oidcSubject: identity.subject },
      },
    });
  }

  private async linkProvisional(identity: VerifiedIdentity, email: string) {
    const candidates = await this.db.user.findMany({
      where: { oidcIssuer: identity.issuer, email },
      take: 2,
    });
    const provisional = candidates.filter((u) => u.oidcSubject === u.id);
    if (candidates.length !== 1 || provisional.length !== 1) return undefined;
    const candidate = provisional[0]!;

    const claimed = await this.db.user.updateMany({
      where: { id: candidate.id, oidcIssuer: identity.issuer, oidcSubject: candidate.id },
      data: { oidcSubject: identity.subject },
    });
    if (claimed.count !== 1) return this.findBySubject(identity); // someone else claimed it first
    this.logger.log(`linked identity to provisional user ${candidate.id} by verified e-mail`);
    return { ...candidate, oidcSubject: identity.subject };
  }
}
