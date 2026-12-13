/** OpenAPI paths mounted outside the `/api/v1` prefix (`app.setGlobalPrefix(..., { exclude })` in app.setup.ts). */
export const UNPREFIXED = ['/health', '/ready', '/metrics'] as const;

/** URL path of an OpenAPI path template (parameters already substituted). */
export const urlOf = (path: string): string =>
  (UNPREFIXED as readonly string[]).some((p) => path === p) ? path : `/api/v1${path}`;
