export interface TelemetryHandle {
  readonly enabled: boolean;
  shutdown(): Promise<void>;
}

const NOOP: TelemetryHandle = { enabled: false, shutdown: () => Promise.resolve() };

/** True when an OTLP endpoint is configured and the SDK is not switched off. */
export function telemetryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.OTEL_SDK_DISABLED === 'true') return false;
  return Boolean(
    env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim(),
  );
}

/**
 * Starts the OpenTelemetry SDK (OTLP/HTTP exporter, configured only through the standard `OTEL_*` variables) with HTTP,
 * NestJS, PostgreSQL and ioredis (BullMQ's client) instrumentation. A no-op when no endpoint is configured. Call it
 * before the application modules are loaded so the instrumentations can patch them.
 */
export async function initTelemetry(
  serviceName: string,
  env: Record<string, string | undefined> = process.env,
): Promise<TelemetryHandle> {
  if (!telemetryEnabled(env)) return NOOP;
  const [{ NodeSDK }, { OTLPTraceExporter }, http, ioredis, pg, nest] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-http'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-ioredis'),
    import('@opentelemetry/instrumentation-pg'),
    import('@opentelemetry/instrumentation-nestjs-core'),
  ]);
  const sdk = new NodeSDK({
    serviceName: env.OTEL_SERVICE_NAME?.trim() || serviceName,
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      new http.HttpInstrumentation(),
      new nest.NestInstrumentation(),
      new pg.PgInstrumentation(),
      new ioredis.IORedisInstrumentation(),
    ],
  });
  sdk.start();
  return { enabled: true, shutdown: () => sdk.shutdown() };
}
