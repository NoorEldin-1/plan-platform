import { assertProductionSecurity } from './lib/security/startup';

/** Runs once when the server starts (Next.js instrumentation hook). */
export function register(): void {
  // Not while building: the build has no runtime secrets, the started server does.
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build')
    return;
  assertProductionSecurity(process.env);
}
