export interface PgUrls {
  /** bootstrap superuser: ONLY for creating roles and for assertions about the catalog */
  superuser: string;
  /** plan_migrator (owner) */
  migrator: string;
  /** plan_app (runtime, restricted) */
  app: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    pgUrls: PgUrls;
  }
}
