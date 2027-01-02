import { sha256Hex, uploadErrorKind, type FileItem } from '../../lib/api/files';
import { completeUploadAction, createUploadAction } from './actions';

/** Sends the bytes to the presigned URL (XHR: `fetch` has no upload progress). Resolves with the HTTP status. */
function putWithProgress(
  upload: { url: string; headers: Record<string, string> },
  body: Blob,
  onProgress: (pct: number) => void,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', upload.url);
    for (const [k, v] of Object.entries(upload.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => resolve(xhr.status);
    xhr.onerror = () => reject(new Error('network'));
    xhr.send(body);
  });
}

/** The server checks a few uploads at a time and answers UPLOAD_BUSY beyond that. */
const BUSY_RETRIES = 8;
const BUSY_DELAY_MS = 2000;

async function completeWhenFree(fileId: string, note: string | undefined) {
  for (let attempt = 0; ; attempt++) {
    const done = await completeUploadAction(fileId, note);
    if (done.ok || done.error.code !== 'UPLOAD_BUSY' || attempt >= BUSY_RETRIES) return done;
    // spread a batch out, so its files do not all come back at the same instant
    await new Promise((r) => setTimeout(r, BUSY_DELAY_MS * (1 + Math.random() / 2)));
  }
}

export type UploadResult = { ok: true; file: FileItem } | { ok: false; error: string };

/**
 * Uploads one file: hash, intent, PUT to the object store, complete. The file is stored when this resolves but stays
 * unusable until its malware scan is clean. `error` is a key under `files.errors`.
 */
export async function uploadFile(
  target: { resourceType: string; resourceId: string },
  file: File,
  options: { note?: string; onProgress?: (pct: number) => void } = {},
): Promise<UploadResult> {
  if (file.size === 0) return { ok: false, error: 'empty' };
  // Reading it would only fill the memory: no server is set up to take more (UPLOAD_MAX_BYTES has the same ceiling).
  if (file.size > 100 * 1024 * 1024) return { ok: false, error: 'size' };
  try {
    const sha256 = await sha256Hex(await file.arrayBuffer());
    const created = await createUploadAction({
      ...target,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      sha256,
    });
    if (!created.ok) return { ok: false, error: uploadErrorKind(created.error.code) };
    options.onProgress?.(0);
    const status = await putWithProgress(created.data.upload, file, (pct) =>
      options.onProgress?.(pct),
    );
    if (status < 200 || status >= 300) return { ok: false, error: 'network' };
    const done = await completeWhenFree(created.data.file.id, options.note);
    return done.ok
      ? { ok: true, file: done.data }
      : { ok: false, error: uploadErrorKind(done.error.code) };
  } catch {
    return { ok: false, error: 'network' };
  }
}
