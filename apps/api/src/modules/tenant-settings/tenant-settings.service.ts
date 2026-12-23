import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import {
  FEATURE_FLAG_KEYS,
  enabledFeatureFlags,
  type FeatureFlagKey,
  type FeatureFlagMap,
} from '@plan/types';
import { can, orgResource } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { staleVersion } from '../organizations/errors.js';
import { FeatureFlagsService } from './feature-flags.service.js';
import type {
  UpdateFeatureFlagsBody,
  UpdateTenantSettingsBody,
} from './tenant-settings.schemas.js';

export interface TenantSettingsDto {
  supportEmail: string | null;
  /** Hour of day (organization time zone) at which the worker sends the daily summary. */
  notificationDigestHour: number;
  allowGuestInvites: boolean;
  /** Chat messages older than this many days are deleted; null keeps them. */
  chatRetentionDays: number | null;
  /** 0 until the first change is saved (the values above are then the platform defaults). */
  version: number;
  updatedAt: string | null;
}

export interface FeatureFlagDto {
  key: FeatureFlagKey;
  enabled: boolean;
  /** The platform default (environment) the tenant falls back to. */
  defaultEnabled: boolean;
  /** True when this organization overrides the default. */
  overridden: boolean;
}

export interface FeatureFlagsDto {
  /** Per-flag detail (defaults, overrides): only for holders of `settings.manage`. */
  flags?: FeatureFlagDto[];
  /** Keys that are on for this organization (what the web session carries). */
  enabled: FeatureFlagKey[];
}

const SETTINGS_DEFAULTS = {
  supportEmail: null,
  notificationDigestHour: 8,
  allowGuestInvites: true,
  chatRetentionDays: null,
} as const;

@Injectable()
export class TenantSettingsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly flags: FeatureFlagsService,
  ) {}

  async getSettings(actor: Actor): Promise<TenantSettingsDto> {
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const row = await tx.tenantSettings.findFirst({
          where: { organizationId: actor.organizationId },
        });
        return row
          ? {
              supportEmail: row.supportEmail,
              notificationDigestHour: row.notificationDigestHour,
              allowGuestInvites: row.allowGuestInvites,
              chatRetentionDays: row.chatRetentionDays,
              version: row.version,
              updatedAt: row.updatedAt.toISOString(),
            }
          : { ...SETTINGS_DEFAULTS, version: 0, updatedAt: null };
      },
      { db: this.db },
    );
  }

  async updateSettings(actor: Actor, body: UpdateTenantSettingsBody): Promise<TenantSettingsDto> {
    await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const current = await tx.tenantSettings.findFirst({
          where: { organizationId: actor.organizationId },
        });
        if (
          body.expectedVersion !== undefined &&
          body.expectedVersion !== (current?.version ?? 0)
        ) {
          throw staleVersion('Tenant settings');
        }
        const data = {
          ...(body.supportEmail !== undefined ? { supportEmail: body.supportEmail } : {}),
          ...(body.notificationDigestHour !== undefined
            ? { notificationDigestHour: body.notificationDigestHour }
            : {}),
          ...(body.allowGuestInvites !== undefined
            ? { allowGuestInvites: body.allowGuestInvites }
            : {}),
          ...(body.chatRetentionDays !== undefined
            ? { chatRetentionDays: body.chatRetentionDays }
            : {}),
          updatedByUserId: actor.userId,
        };
        if (current) {
          const res = await tx.tenantSettings.updateMany({
            where: {
              id: current.id,
              organizationId: actor.organizationId,
              version: current.version,
            },
            data,
          });
          if (res.count !== 1) throw staleVersion('Tenant settings');
        } else {
          await tx.tenantSettings.create({
            data: { organizationId: actor.organizationId, ...data },
          });
        }
        await recordChange(tx, actor, {
          operation: 'tenant_settings.update',
          resourceType: 'tenant_settings',
          resourceId: current?.id ?? null,
          summary: {
            changed: Object.keys(body)
              .filter((k) => k !== 'expectedVersion')
              .sort(),
            before: current
              ? {
                  supportEmail: current.supportEmail,
                  notificationDigestHour: current.notificationDigestHour,
                  allowGuestInvites: current.allowGuestInvites,
                  chatRetentionDays: current.chatRetentionDays,
                }
              : { ...SETTINGS_DEFAULTS },
            after: {
              ...(body.supportEmail !== undefined ? { supportEmail: body.supportEmail } : {}),
              ...(body.notificationDigestHour !== undefined
                ? { notificationDigestHour: body.notificationDigestHour }
                : {}),
              ...(body.allowGuestInvites !== undefined
                ? { allowGuestInvites: body.allowGuestInvites }
                : {}),
              ...(body.chatRetentionDays !== undefined
                ? { chatRetentionDays: body.chatRetentionDays }
                : {}),
            },
          },
        });
      },
      { db: this.db },
    );
    return this.getSettings(actor);
  }

  private toDto(
    actor: Actor,
    effective: FeatureFlagMap,
    overrides: ReadonlySet<string>,
  ): FeatureFlagsDto {
    const defaults = this.flags.platformDefaults();
    // Plain members only learn which features are on; the platform defaults and overrides are for managers.
    if (!can(actor.principal, 'settings.manage', orgResource(actor.organizationId))) {
      return { enabled: enabledFeatureFlags(effective) };
    }
    return {
      flags: FEATURE_FLAG_KEYS.map((key) => ({
        key,
        enabled: effective[key],
        defaultEnabled: defaults[key],
        overridden: overrides.has(key),
      })),
      enabled: enabledFeatureFlags(effective),
    };
  }

  async getFlags(actor: Actor): Promise<FeatureFlagsDto> {
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const rows = await tx.tenantFeatureFlag.findMany({
          where: { organizationId: actor.organizationId },
          select: { key: true },
        });
        return this.toDto(
          actor,
          await this.flags.resolveIn(tx, actor.organizationId),
          new Set(rows.map((r) => r.key)),
        );
      },
      { db: this.db },
    );
  }

  /** `true`/`false` sets an override for this organization; `null` removes it (the platform default applies again). */
  async updateFlags(actor: Actor, body: UpdateFeatureFlagsBody): Promise<FeatureFlagsDto> {
    await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const before = await this.flags.resolveIn(tx, actor.organizationId);
        const changes: Record<string, { from: boolean; to: boolean }> = {};
        for (const key of FEATURE_FLAG_KEYS) {
          const wanted = body.flags[key];
          if (wanted === undefined) continue;
          if (wanted === null) {
            await tx.tenantFeatureFlag.deleteMany({
              where: { organizationId: actor.organizationId, key },
            });
          } else {
            await tx.tenantFeatureFlag.upsert({
              where: { organizationId_key: { organizationId: actor.organizationId, key } },
              create: {
                organizationId: actor.organizationId,
                key,
                enabled: wanted,
                updatedByUserId: actor.userId,
              },
              update: { enabled: wanted, updatedByUserId: actor.userId },
            });
          }
        }
        const after = await this.flags.resolveIn(tx, actor.organizationId);
        for (const key of FEATURE_FLAG_KEYS) {
          if (before[key] !== after[key]) changes[key] = { from: before[key], to: after[key] };
        }
        await recordChange(tx, actor, {
          operation: 'feature_flags.update',
          resourceType: 'feature_flag',
          resourceId: null,
          summary: { requested: body.flags, effectiveChanges: changes },
          // Consumers (e.g. the search backfill when `search.meilisearch` turns on) react to effective changes only.
          ...(Object.keys(changes).length > 0
            ? { eventType: 'tenant.feature_flags.updated', payload: { changes } }
            : {}),
        });
      },
      { db: this.db },
    );
    this.flags.invalidate(actor.organizationId);
    return this.getFlags(actor);
  }
}
