import 'server-only';
import { OrgApiError } from '../../../lib/api/org';

export type Loaded<T> =
  { kind: 'ok'; data: T } | { kind: 'noAccess' } | { kind: 'notFound' } | { kind: 'error' };

/** Runs a page's data loader and turns API failures into states the page can render (never an unhandled 500). */
export async function load<T>(fn: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { kind: 'ok', data: await fn() };
  } catch (e) {
    if (e instanceof OrgApiError && e.status === 403) return { kind: 'noAccess' };
    if (e instanceof OrgApiError && (e.status === 404 || e.code === 'INVALID_ID'))
      return { kind: 'notFound' };
    return { kind: 'error' };
  }
}
