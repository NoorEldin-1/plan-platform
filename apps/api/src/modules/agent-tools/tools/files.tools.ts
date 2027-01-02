import { listFilesQuery } from '../../files/files.dto.js';
import { FilesService } from '../../files/files.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const fileId = idParam('File id (use list_files to find it)');

/**
 * Files: metadata and a short-lived signed download link. The byte upload (`POST /files/uploads` + the PUT +
 * `POST /files/:id/complete`) is excluded: a model cannot stream bytes to the storage URL.
 */
export const FILES_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_files',
    module: 'files',
    kind: 'read',
    sensitive: false,
    permission: 'file.read',
    route: 'GET /files',
    description:
      'List the files attached to something (resourceType e.g. "task", "project", "deliverable"; resourceId uuid): names, types, sizes, scan status.',
    input: routeInput({}, listFilesQuery),
    run: async (actor, args) => {
      const { rest } = splitArgs(args, [], listFilesQuery);
      return { items: await svc(FilesService).list(actor, rest) };
    },
  }),
  tool({
    name: 'list_deliverable_versions',
    module: 'files',
    kind: 'read',
    sensitive: false,
    permission: 'file.read',
    route: 'GET /files/deliverables/:deliverableId/versions',
    description:
      'The uploaded versions of a deliverable, newest first, with their files and notes.',
    input: routeInput({ deliverableId: idParam('Deliverable id') }),
    run: async (actor, args) => ({
      items: await svc(FilesService).listVersions(actor, args.deliverableId.toLowerCase()),
    }),
  }),
  tool({
    name: 'get_file',
    module: 'files',
    kind: 'read',
    sensitive: false,
    permission: 'file.read',
    route: 'GET /files/:id',
    description:
      'Read the metadata of one file (name, type, size, checksum, scan status, version).',
    input: routeInput({ id: fileId }),
    run: (actor, args) => svc(FilesService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'get_file_download_link',
    module: 'files',
    kind: 'read',
    sensitive: false,
    permission: 'file.read',
    route: 'GET /files/:id/download',
    description:
      'A short-lived signed link to download a file (clean files only): { url, expiresAt, fileName }. Give the link to the user.',
    input: routeInput({ id: fileId }),
    run: (actor, args) => svc(FilesService).download(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'delete_file',
    module: 'files',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'file.delete',
    route: 'DELETE /files/:id',
    description:
      'Delete a file of a project (its Files tab, its Studio, or a version of a deliverable). For the project owner, its managers and organization owners. It disappears for everyone and cannot be brought back from Plane. Refused while it is shared with a client, handed in with a task or linked to a stage.',
    input: routeInput({ id: fileId }),
    run: async (actor, args) => {
      await svc(FilesService).remove(actor, args.id.toLowerCase());
      return { deleted: true };
    },
  }),
];
