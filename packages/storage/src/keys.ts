/**
 * Object keys are built by the server from UUIDs only; a client-supplied string never reaches a key.
 *  - incoming: where the presigned PUT writes. Never served.
 *  - final:    written by the scan worker from the exact bytes it scanned. The only key a download URL names.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertUuid(v: string, what: string): string {
  if (!UUID.test(v)) throw new Error(`${what} must be a lowercase UUID`);
  return v;
}

export const incomingKey = (organizationId: string, fileId: string): string =>
  `incoming/${assertUuid(organizationId, 'organizationId')}/${assertUuid(fileId, 'fileId')}`;

export const finalKey = (organizationId: string, fileId: string): string =>
  `files/${assertUuid(organizationId, 'organizationId')}/${assertUuid(fileId, 'fileId')}`;
