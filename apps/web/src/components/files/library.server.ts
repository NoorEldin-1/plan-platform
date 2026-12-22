import 'server-only';
import type { FileItem } from '../../lib/api/files';
import { getFilesApi } from '../../lib/api/files.server';

/** Newest images that get a preview; older ones show an icon and can still be downloaded. */
const MAX_PREVIEWS = 48;

/** Files of one resource with signed preview URLs for its clean images. A preview that fails is left out. */
export async function loadLibrary(
  resourceType: string,
  resourceId: string,
): Promise<{ files: FileItem[]; previews: Record<string, string> }> {
  const api = await getFilesApi();
  const files = await api.listFiles({ resourceType, resourceId });
  const images = files
    .filter((x) => x.usable && x.mimeType.startsWith('image/'))
    .slice(0, MAX_PREVIEWS);
  const links = await Promise.all(
    images.map((x) =>
      api
        .downloadLink(x.id)
        .then((l) => [x.id, l.url] as const)
        .catch(() => null),
    ),
  );
  return { files, previews: Object.fromEntries(links.filter((x) => x !== null)) };
}
