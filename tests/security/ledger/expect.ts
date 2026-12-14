import type { Persona } from '../support/world.js';

/**
 * What one caller must get back from one operation.
 *  - a status (or a list of acceptable statuses): exact.
 *  - `'own'`: the call is legitimate inside the caller's OWN scope (its own organization, its own identity). Any
 *    non-5xx answer is accepted, but a 2xx answer must not contain a single id of Org A's rows or people.
 *  - `'denied'`: the request names Org A's ids in its body or query; any 4xx is accepted, never 2xx, never 5xx.
 */
export type Outcome = number | readonly number[] | 'own' | 'denied';

export type HttpExpectation = Readonly<Record<Persona, Outcome>> & { readonly note?: string };

/** anonymous, foreign member, same-org without permission, foreign owner. */
export const x = (
  anonymous: Outcome,
  foreignMember: Outcome,
  noPermission: Outcome,
  foreignOwner: Outcome,
  note?: string,
): HttpExpectation => ({
  anonymous,
  foreignMember,
  noPermission,
  foreignOwner,
  ...(note ? { note } : {}),
});

export function describeOutcome(o: Outcome): string {
  if (typeof o === 'number') return String(o);
  if (typeof o === 'string') return o;
  return o.join('|');
}
