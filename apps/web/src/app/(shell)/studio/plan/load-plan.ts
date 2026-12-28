import 'server-only';
import { getOrgApi } from '../../../../lib/api/org.server';
import type { Page } from '../../../../lib/api/org';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { isoToday } from '../../../../components/home/today';
import type { PlanPeople } from '../../../../components/content-plan/post-drawer';
import type { Session } from '../../../../lib/session-model';

const MAX_PAGES = 10;
async function all<T>(page: (cursor?: string) => Promise<Page<T>>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const next = await page(cursor);
    out.push(...next.items);
    if (!next.nextCursor) break;
    cursor = next.nextCursor;
  }
  return out;
}

/** The organization's time zone, and today in it: the plan's dates and times are written in that zone. */
export async function planClock(session: Session): Promise<{ today: string; timeZone?: string }> {
  const timeZone = await getOrgApi()
    .then((api) => api.getOrganization(session.organization.id))
    .then((o) => o.timeZone)
    .catch(() => undefined);
  return { today: isoToday(timeZone), timeZone };
}

export interface PlanProject extends PlanPeople {
  /** Every name the project is known by, to recognise it in a sheet. */
  names: string[];
}
/** The projects this person can open; a role without projects simply gets the company plan. */
export async function planProjects(locale: string): Promise<PlanProject[]> {
  try {
    const api = await getProjectsApi();
    const items = await all((cursor) => api.listProjects({ limit: 100, cursor }));
    return items.map((p) => ({
      id: p.id,
      name: (locale === 'ar' && p.titleAr) || p.title,
      names: [p.title, p.titleAr, p.code].filter((n): n is string => !!n),
    }));
  } catch {
    return [];
  }
}
/** Who a post can be given to. A role that may not list members keeps the owners as they are. */
export async function planPeople(): Promise<PlanPeople[]> {
  try {
    const api = await getOrgApi();
    const items = await all((cursor) => api.listMembers({ status: 'active', limit: 100, cursor }));
    return items.map((m) => ({ id: m.id, name: m.displayName }));
  } catch {
    return [];
  }
}
