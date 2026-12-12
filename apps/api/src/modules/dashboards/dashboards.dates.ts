/**
 * Tenant-local report boundaries (spec p.10). The pure date functions live in `@plan/reports`, which the reports
 * module and the worker share; this module keeps the dashboard's import path stable.
 */
export {
  DEFAULT_PERIOD_DAYS,
  MAX_PERIOD_DAYS,
  addDays,
  dayInZone,
  daysBetween,
  isCalendarDay,
  resolvePeriod,
  startOfDayUtc,
  type ReportPeriod,
} from '@plan/reports';
