/** Where the browser opens its socket: `REALTIME_URL` when set (a public hostname for the API), else the API's origin. */
export function realtimeOrigin(apiBaseUrl: string, override: string | undefined): string {
  const raw = override?.trim();
  return (raw ? new URL(raw) : new URL(apiBaseUrl)).origin;
}
