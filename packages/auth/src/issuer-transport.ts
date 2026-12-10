/**
 * Transport rule for the OIDC issuer in production: https, with one exception. A loopback issuer
 * (`http://localhost`, `127.0.0.0/8`, `::1`) is on the same machine as the service talking to it, so its traffic
 * never crosses a network and browsers themselves treat these origins as secure contexts. That keeps a
 * single-host stack (a developer machine, CI, an all-in-one install with Keycloak on localhost) runnable with
 * production builds, while any issuer reachable over a network must be https.
 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  const octets = host.split('.');
  return (
    octets.length === 4 &&
    octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255) &&
    octets[0] === '127'
  );
}

/** True when `issuer` may be used in production: https, or http on a loopback host. */
export function issuerTransportAllowedInProduction(issuer: URL): boolean {
  return (
    issuer.protocol === 'https:' || (issuer.protocol === 'http:' && isLoopbackHost(issuer.hostname))
  );
}
