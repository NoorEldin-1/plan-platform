/**
 * Prints a ledger line for every OpenAPI operation that `ledger/http.ts` does not cover yet, with the DEFAULT
 * expectation derived from the operation's access mode and parameters. It is a starting point, not an answer: read
 * the controller and the service, decide the concealment rule (403 vs 404) and record the reason, then paste.
 *
 *   pnpm --filter @plan/security exec tsx scripts/scaffold-http-ledger.ts [--all]
 */
import { operations, type Operation } from '../inventory/openapi.js';
import { HTTP_LEDGER } from '../ledger/http.js';
import { paramSource } from '../ledger/params.js';
import { hasUuid } from '../support/synth.js';
import type { Outcome } from '../ledger/expect.js';

const fmt = (o: Outcome): string =>
  typeof o === 'string' ? `'${o}'` : typeof o === 'number' ? String(o) : `[${o.join(', ')}]`;

export function defaultExpectation(op: Operation): [Outcome, Outcome, Outcome, Outcome] {
  const tableParams = op.pathParams.filter((p) => {
    const s = paramSource(op.path, p);
    return s !== undefined && 'table' in s;
  });
  const foreignIds = tableParams.length > 0;
  const idor = hasUuid(op.body) || op.query.some((q) => hasUuid(q.schema));
  if (op.access === 'public') return [404, 404, 404, 404];
  // A GET list filtered by an Org A id answers an empty Org B page (leak-checked); a write must refuse it.
  const owner: Outcome = foreignIds ? 404 : idor && op.method !== 'GET' ? 'denied' : 'own';
  if (op.access === 'identity') return [401, 'own', 'own', owner];
  if (op.access === 'authenticated') return [401, 403, foreignIds ? 404 : 'own', owner];
  return [401, 403, 403, owner];
}

const all = process.argv.includes('--all');
for (const op of operations()) {
  if (!all && HTTP_LEDGER[op.key]) continue;
  const d = defaultExpectation(op).map(fmt).join(', ');
  console.log(`  '${op.key}': x(${d}),`);
}
