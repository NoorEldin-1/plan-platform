import { describe, expect, it } from 'vitest';
import { initTelemetry, telemetryEnabled } from './telemetry.js';

describe('telemetry', () => {
  it('is a no-op when no OTLP endpoint is configured', async () => {
    expect(telemetryEnabled({})).toBe(false);
    const handle = await initTelemetry('svc', {});
    expect(handle.enabled).toBe(false);
    await handle.shutdown();
  });

  it('is enabled by an endpoint unless explicitly disabled', () => {
    expect(telemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel:4318' })).toBe(true);
    expect(
      telemetryEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://otel:4318/v1/traces' }),
    ).toBe(true);
    expect(
      telemetryEnabled({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel:4318',
        OTEL_SDK_DISABLED: 'true',
      }),
    ).toBe(false);
  });
});
