import type { ActingClient } from '@plan/testing';

/** One lifecycle move through the API with the project's current version, as the web app sends it. */
export async function moveProject<T = unknown>(
  api: ActingClient,
  projectId: string,
  to: string,
  extra: Record<string, unknown> = {},
) {
  const current = await api.get<{ version?: number }>(`projects/${projectId}`);
  return api.post<T>(`projects/${projectId}/transitions`, {
    to,
    expectedVersion: current.body.version ?? 1,
    ...extra,
  });
}
