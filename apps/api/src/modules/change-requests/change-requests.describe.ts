import type { ApprovalDescriber, ApprovalSubject } from '../approvals/index.js';

const merges = (payload: unknown): { from: string; to: string }[] => {
  const actions = (payload as { actions?: unknown } | null)?.actions;
  if (!Array.isArray(actions)) return [];
  return actions.flatMap((a) => {
    const x = a as { kind?: unknown; from?: unknown; to?: unknown };
    return x.kind === 'merge' && typeof x.from === 'string' && typeof x.to === 'string'
      ? [{ from: x.from, to: x.to }]
      : [];
  });
};

/** "Merge S4 into S3, S10 into an internal demo" in both languages. */
export function tailoringText(payload: unknown): { en: string; ar: string } {
  const list = merges(payload);
  return {
    en: list
      .map((m) =>
        m.to === 'internal_demo' ? `${m.from} into an internal demo` : `${m.from} into ${m.to}`,
      )
      .join(', '),
    ar: list
      .map((m) => (m.to === 'internal_demo' ? `${m.from} في عرض داخلي` : `${m.from} في ${m.to}`))
      .join('، '),
  };
}

/**
 * Names change requests on the approval screens: the project, then what changes. A procedure tailoring request reads
 * "Tailoring request · merge S4 into S3" / "طلب تكييف · دمج S4 في S3" and links to the Procedure tab; any other change
 * request shows its title and links to the project.
 */
export const describeChangeRequests: ApprovalDescriber = async (tx, organizationId, ids) => {
  const rows = await tx.changeRequest.findMany({
    where: { organizationId, id: { in: ids } },
    select: { id: true, projectId: true, title: true, kind: true, payload: true },
  });
  const projects = await tx.project.findMany({
    where: { organizationId, id: { in: [...new Set(rows.map((r) => r.projectId))] } },
    select: { id: true, title: true, titleAr: true },
  });
  const byId = new Map(projects.map((p) => [p.id, p]));
  const out = new Map<string, ApprovalSubject>();
  for (const r of rows) {
    const p = byId.get(r.projectId);
    if (!p) continue;
    const tailoring = r.kind === 'procedure_tailoring' ? tailoringText(r.payload) : null;
    out.set(r.id, {
      title: p.title,
      titleAr: p.titleAr || p.title,
      detail: tailoring?.en ? `Tailoring request · merge ${tailoring.en}` : r.title,
      detailAr: tailoring?.ar ? `طلب تكييف · دمج ${tailoring.ar}` : r.title,
      link: tailoring ? `/projects/${r.projectId}/procedure` : `/projects/${r.projectId}/risks`,
    });
  }
  return out;
};
