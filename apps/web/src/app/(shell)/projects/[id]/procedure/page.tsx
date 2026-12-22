import { redirect } from 'next/navigation';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';

/** The procedure lives on the Work page: links to the old tab (approvals, notifications) open its current stage. */
export default async function ProjectProcedurePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const code = await getProceduresApi()
    .then((api) => api.getProjectProcedure(id))
    .then((p) => p.progress.currentStage?.code)
    .catch(() => undefined);
  redirect(
    `/projects/${encodeURIComponent(id)}/board${code ? `?stage=${encodeURIComponent(code)}` : ''}`,
  );
}
