import 'server-only';
import { getOrgApi } from '../../lib/api/org.server';
import { getProjectsApi } from '../../lib/api/projects.server';
import type { Option } from './goal-forms';

/** Departments and projects offered by the goal form; a list that cannot be read is simply empty. */
export async function goalOptions(ar: boolean): Promise<{
  departments: Option[];
  projects: Option[];
}> {
  const [departments, projects] = await Promise.all([
    getOrgApi()
      .then((api) => api.listDepartments({ limit: 100 }))
      .then((p) => p.items.map((d) => ({ id: d.id, label: d.name })))
      .catch(() => []),
    getProjectsApi()
      .then((api) => api.listProjects({ limit: 100 }))
      .then((p) =>
        p.items.map((x) => ({
          id: x.id,
          label: `${x.code} · ${ar && x.titleAr ? x.titleAr : x.title}`,
        })),
      )
      .catch(() => []),
  ]);
  return { departments, projects };
}
