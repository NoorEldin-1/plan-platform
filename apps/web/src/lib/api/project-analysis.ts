import type { OrgTransport } from './org';
import { makeCall } from './rest';

export type AnalysisStatus = 'not_started' | 'on_track' | 'at_risk' | 'late' | 'done';

export interface ProjectAnalysis {
  source: 'ai' | 'rules';
  status: AnalysisStatus;
  headline: string;
  summary: string;
  risks: { title: string; why: string; action: string }[];
  delays: string[];
  nextSteps: string[];
  facts: {
    progress: number | null;
    elapsed: number;
    daysLeft: number;
    tasksTotal: number;
    tasksDone: number;
    overdue: number;
    blocked: number;
    openRisks: number;
  };
  generatedAt: string;
}

export function analyzeProject(
  transport: OrgTransport,
  projectId: string,
  locale: 'en' | 'ar',
): Promise<ProjectAnalysis> {
  return makeCall(transport)('POST', `/projects/${encodeURIComponent(projectId)}/analysis`, {
    locale,
  });
}
