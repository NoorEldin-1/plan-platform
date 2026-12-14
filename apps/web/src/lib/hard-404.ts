import 'server-only';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

/**
 * Real HTTP 404 for an unknown record, without giving up the instant loading skeleton.
 *
 * A page under a `loading.tsx` boundary streams its skeleton first, so by the time the page finds out that the record
 * does not exist the status line (200) has been sent. Calling `notFound()` from a LAYOUT instead, which sits above
 * the boundary, still produces a real 404. But a layout that waits for the record would also delay the skeleton on
 * every in-app navigation, which is what the boundaries are for. The two needs split cleanly:
 *
 *  - document requests (typed URL, bookmark, shared link, crawler, curl) have no `RSC` request header. The status code
 *    matters there, and nobody is clicking through a client navigation, so the layout checks and returns 404;
 *  - the app's own navigations and prefetches are RSC requests (header `RSC: 1`). They skip the check, show the
 *    skeleton at once, and the page renders its not-found state as before (no HTTP status is read by the router).
 *
 * The layout must have NO loading.tsx in any ancestor folder (the boundary would stream the status first); the list
 * pages of such sections live in a `(list)` route group with their own loading.tsx. loading-coverage.test.ts enforces it.
 *
 * If the header were ever missing from RSC requests the check would simply run for them too: slower, still correct.
 * `tests/e2e/auth/not-found-status.spec.ts` pins the document behaviour.
 */
export async function isDocumentRequest(): Promise<boolean> {
  return !(await headers()).has('rsc');
}

/** Calls `notFound()` on a document request when `isMissing` says the record does not exist. Errors count as "unknown". */
export async function notFoundOnDocumentLoad(isMissing: () => Promise<boolean>): Promise<void> {
  if (!(await isDocumentRequest())) return;
  let missing: boolean;
  try {
    missing = await isMissing();
  } catch {
    return; // a failing API is the page's job to report, not a reason to claim the record is gone
  }
  if (missing) notFound();
}
