import { ReportError, type ReportTypeDefinition } from './types.js';
import { budgetVariance } from './types/budget.js';
import { projectsOverview } from './types/projects.js';
import { taskThroughput } from './types/throughput.js';
import { timeByPeriod } from './types/time.js';

const registry = new Map<string, ReportTypeDefinition>();

/** Adds a report type (timesheets and capacity plug in here when they land). A duplicate id is a programming error. */
export function registerReportType(def: ReportTypeDefinition): void {
  if (registry.has(def.id)) throw new Error(`report type ${def.id} is already registered`);
  registry.set(def.id, def);
}

export const reportTypeIds = (): string[] => [...registry.keys()];

export function getReportType(id: string): ReportTypeDefinition {
  const def = registry.get(id);
  if (!def) throw new ReportError('unknown_report_type', `Unknown report type: ${id}`);
  return def;
}

for (const def of [projectsOverview, taskThroughput, budgetVariance, timeByPeriod])
  registerReportType(def);
