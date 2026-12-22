import { ReportError, type ReportTypeDefinition } from './types.js';
import { budgetVariance } from './types/budget.js';
import { campaignsOverview } from './types/campaigns.js';
import { overdueTasks } from './types/overdue.js';
import { projectsOverview } from './types/projects.js';
import { risksOverview } from './types/risks.js';
import { teamPerformance } from './types/team.js';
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

/** The extra org permission a type needs (undefined for unknown types and types without one). */
export const reportTypeRequires = (id: string): ReportTypeDefinition['requires'] =>
  registry.get(id)?.requires;

for (const def of [
  projectsOverview,
  overdueTasks,
  taskThroughput,
  teamPerformance,
  risksOverview,
  budgetVariance,
  timeByPeriod,
  campaignsOverview,
])
  registerReportType(def);
