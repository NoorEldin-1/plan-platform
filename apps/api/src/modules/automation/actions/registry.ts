import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@plan/database';
import { DB } from '../../../database/database.module.js';
import { ApprovalsService } from '../../approvals/index.js';
import { NotificationsService } from '../../notifications/index.js';
import { ReportsService } from '../../reports/index.js';
import { TasksService } from '../../tasks/index.js';
import { TaskTransitionsService } from '../../tasks/transitions/index.js';
import { AUTOMATION_SECRETS, type AutomationSecrets } from '../automation.config.js';
import { OUTBOUND_CONFIG, type OutboundConfig } from '../outbound/http-client.js';
import { buildActions } from './actions.js';
import type { AutomationAction } from './types.js';

/** The action registry: the only actions a workflow may use. */
@Injectable()
export class AutomationRegistry {
  private readonly byKey = new Map<string, AutomationAction<unknown>>();

  constructor(
    @Inject(DB) db: PrismaClient,
    tasks: TasksService,
    transitions: TaskTransitionsService,
    approvals: ApprovalsService,
    notifications: NotificationsService,
    reports: ReportsService,
    @Inject(AUTOMATION_SECRETS) secrets: AutomationSecrets | null,
    @Inject(OUTBOUND_CONFIG) outbound: OutboundConfig,
  ) {
    for (const a of buildActions({
      db,
      tasks,
      transitions,
      approvals,
      notifications,
      reports,
      secrets,
      outbound,
    }))
      this.register(a);
  }

  register(action: AutomationAction<unknown>): void {
    if (this.byKey.has(action.key))
      throw new Error(`Automation action ${action.key} is already registered`);
    this.byKey.set(action.key, action);
  }

  get(key: string): AutomationAction<unknown> | undefined {
    return this.byKey.get(key);
  }

  keys(): string[] {
    return [...this.byKey.keys()].sort();
  }

  describe(): { key: string; requiredPermission: string }[] {
    return this.keys().map((key) => ({
      key,
      requiredPermission: this.byKey.get(key)!.requiredPermission,
    }));
  }
}
