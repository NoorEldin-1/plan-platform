import { describe, expect, it, vi } from 'vitest';
import { OrgApiError } from './org';
import { createHttpFilesApi, sha256Hex, uploadErrorKind } from './files';

const ok = (body: unknown = {}, status = 200) => ({ status, body });

describe('createHttpFilesApi', () => {
  it('builds paths and bodies, encoding ids', async () => {
    const request = vi.fn(async () => ok({ items: [] }));
    const api = createHttpFilesApi({ request });
    await api.createUpload({
      resourceType: 'deliverable',
      resourceId: 'd',
      fileName: 'a.png',
      mimeType: 'image/png',
      sizeBytes: 3,
      sha256: 'x',
    });
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/files/uploads',
      expect.objectContaining({ sizeBytes: 3 }),
    );
    await api.completeUpload('f/1', 'first cut');
    expect(request).toHaveBeenLastCalledWith('POST', '/files/f%2F1/complete', {
      note: 'first cut',
    });
    await api.completeUpload('f1');
    expect(request).toHaveBeenLastCalledWith('POST', '/files/f1/complete', {});
    await api.downloadLink('f 1');
    expect(request).toHaveBeenLastCalledWith('GET', '/files/f%201/download', undefined);
    await api.deleteFile('f/1');
    expect(request).toHaveBeenLastCalledWith('DELETE', '/files/f%2F1', undefined);
    expect(await api.listVersions('d/1')).toEqual([]);
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/files/deliverables/d%2F1/versions',
      undefined,
    );
    expect(await api.listFiles({ resourceType: 'project', resourceId: 'p' })).toEqual([]);
    expect(request).toHaveBeenLastCalledWith(
      'GET',
      '/files?resourceType=project&resourceId=p',
      undefined,
    );
  });

  it('turns an error response into an OrgApiError with the API code', async () => {
    const request = vi.fn(async () => ({
      status: 409,
      body: {
        error: {
          code: 'FILE_NOT_AVAILABLE',
          message: 'quarantined',
          details: { status: 'quarantined' },
        },
      },
    }));
    const err = await createHttpFilesApi({ request })
      .downloadLink('f')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrgApiError);
    expect(err).toMatchObject({ status: 409, code: 'FILE_NOT_AVAILABLE' });
  });
});

describe('helpers', () => {
  it('hashes with SHA-256', async () => {
    const bytes = new TextEncoder().encode('abc');
    expect(await sha256Hex(bytes.buffer as ArrayBuffer)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('classifies API codes for the user', () => {
    expect(uploadErrorKind('FILE_TYPE_NOT_ALLOWED')).toBe('type');
    expect(uploadErrorKind('FILE_SIZE_EXCEEDED')).toBe('size');
    expect(uploadErrorKind('FILE_EXTENSION_MISMATCH')).toBe('extension');
    expect(uploadErrorKind('FILE_CONTENT_TYPE_MISMATCH')).toBe('rejected');
    expect(uploadErrorKind('PROJECT_ARCHIVED')).toBe('network');
  });
});
