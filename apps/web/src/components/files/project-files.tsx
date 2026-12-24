import { getTranslations } from 'next-intl/server';
import type { DeliverableVersion } from '../../lib/api/files';
import { getFilesApi } from '../../lib/api/files.server';
import { hasPermission } from '../../lib/permissions';
import { getSession } from '../../lib/session';
import { DeliverableVersions } from './deliverable-versions';
import './files.css';

/**
 * Server component: the versions of every deliverable of a project (first load on the server; a failure hands
 * `null` to the client component, which retries and shows its own error). Real sessions only (dev-tools mock
 * sessions have no object store). Renders nothing for members without `file.read`.
 */
export async function ProjectFiles({
  deliverables,
  readOnly,
  canDelete,
}: {
  deliverables: { id: string; name: string }[];
  readOnly: boolean;
  canDelete: boolean;
}) {
  const session = await getSession();
  if (session.mock || deliverables.length === 0) return null;
  if (!hasPermission(session.permissions, 'file.read')) return null;
  const t = await getTranslations('files');
  const api = await getFilesApi().catch(() => null);
  const lists = await Promise.all(
    deliverables.map((d): Promise<DeliverableVersion[] | null> =>
      api ? api.listVersions(d.id).catch(() => null) : Promise.resolve(null),
    ),
  );
  const canUpload = !readOnly && hasPermission(session.permissions, 'file.upload');
  return (
    <section className="stack fl-section" style={{ marginTop: 24 }} data-testid="project-files">
      <h2 className="h3">{t('title')}</h2>
      {deliverables.map((d, i) => (
        <DeliverableVersions
          key={d.id}
          deliverableId={d.id}
          deliverableName={d.name}
          initial={lists[i] ?? null}
          canUpload={canUpload}
          canDelete={canDelete}
        />
      ))}
    </section>
  );
}
