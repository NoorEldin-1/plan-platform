import { z } from 'zod';

/** How many days (today included) a report may still be written for. */
export const DAILY_REPORT_WINDOW_DAYS = 3;
export const DAILY_REPORT_TEXT_MAX = 4000;
export const TEAM_REPORT_MAX_PEOPLE = 500;

export const reportDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'must be a real date');

/** `GET /daily-reports/mine` and `GET /daily-reports/team`: the day to read (default: today in the organization's zone). */
export const dayQuery = z.strictObject({ date: reportDay.optional() });
export type DayQuery = z.output<typeof dayQuery>;

/**
 * `PUT /daily-reports/mine`: saves the caller's report for a day. `submit: false` keeps it a draft (private);
 * `submit: true` sends it. A submitted report can be corrected on the same terms (`submit: true`) but never
 * goes back to a draft.
 */
export const saveReportBody = z.strictObject({
  date: reportDay.optional(),
  accomplished: z.string().trim().max(DAILY_REPORT_TEXT_MAX),
  planNext: z.string().trim().max(DAILY_REPORT_TEXT_MAX).nullish(),
  minutesLogged: z.number().int().min(0).max(1440).nullish(),
  hasBlocker: z.boolean().default(false),
  submit: z.boolean(),
  expectedVersion: z.number().int().min(1).optional(),
});
export type SaveReportBody = z.output<typeof saveReportBody>;

export interface DailyReportDto {
  id: string;
  date: string;
  accomplished: string;
  planNext: string | null;
  minutesLogged: number | null;
  hasBlocker: boolean;
  status: 'draft' | 'submitted';
  submittedAt: string | null;
  version: number;
  updatedAt: string;
}

export interface MyDailyReportDto {
  /** The organization's calendar day right now. */
  today: string;
  /** The day this answer is about. */
  date: string;
  report: DailyReportDto | null;
  /** The day is still open for writing (today and the two days before). */
  editable: boolean;
  /** Status of the last days, newest first, so the person sees what is still missing. */
  recent: { date: string; status: 'draft' | 'submitted' | 'missing' }[];
}

export interface TeamReportRowDto {
  membershipId: string;
  displayName: string;
  /** `draft` means "started but not sent": the content of a draft is never shown to anybody else. */
  status: 'submitted' | 'draft' | 'missing';
  report: DailyReportDto | null;
}

export interface TeamReportsDto {
  today: string;
  date: string;
  items: TeamReportRowDto[];
  submitted: number;
  total: number;
  /** More people are in scope than are listed. */
  truncated: boolean;
}
