/** An API failure as the server actions return it. */
export interface ProcedureError {
  code: string;
  message: string;
  details?: unknown;
}

type Translate = (key: string, values?: Record<string, string>) => string;

const KNOWN = new Set([
  'STAGE_NOT_OWNER',
  'STAGE_LOCKED',
  'STAGE_NOT_READY',
  'STAGE_DONE',
  'INVALID_STATE',
  'FORBIDDEN',
  'SELF_APPROVAL',
]);

const detail = (details: unknown, key: string): string => {
  const v = details && typeof details === 'object' ? (details as Record<string, unknown>)[key] : '';
  return typeof v === 'string' ? v : '';
};

/**
 * The message a stage command failure shows, in the UI language, from the API's error code (the API's own text is
 * English). `t` reads `procedures.tab`, `role` names a procedure role. Unknown codes keep the API text in English and
 * fall back to the generic "not saved" message otherwise.
 */
export function procedureErrorMessage(
  error: ProcedureError,
  t: Translate,
  role: (key: string) => string,
  locale: string,
): string {
  if (KNOWN.has(error.code)) {
    return t(`errors.${error.code}`, {
      role: role(detail(error.details, 'ownerRole')),
      code: detail(error.details, 'blockedBy'),
    });
  }
  return locale === 'en' && error.message ? error.message : t('failed');
}
