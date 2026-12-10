export interface WorkerTestInfra {
  /** plan_app (the API's role: used here to write events the way the API does) */
  appUrl: string;
  /** plan_migrator: fixtures only */
  migratorUrl: string;
  /** plan_worker: what the worker connects as */
  workerUrl: string;
  valkeyUrl: string;
  smtpHost: string;
  smtpPort: number;
  /** Mailpit REST API origin */
  mailpitApi: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    infra: WorkerTestInfra;
  }
}
