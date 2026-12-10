export interface TestInfra {
  /** plan_app (runtime role, RLS enforced). */
  appUrl: string;
  /** plan_migrator (owner): fixtures only. */
  migratorUrl: string;
  /** plan_worker: what the background worker connects as. */
  workerUrl: string;
  /** Port the test OIDC issuer must listen on: the seed was created for exactly this issuer. */
  issuerPort: number;
}

declare module 'vitest' {
  export interface ProvidedContext {
    infra: TestInfra;
  }
}
