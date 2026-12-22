export const KINDS = ['image', 'video', 'document', 'other'] as const;
export type FileKind = (typeof KINDS)[number];

export function fileKind(file: { mimeType: string }): FileKind {
  const m = file.mimeType;
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (
    m === 'application/pdf' ||
    m.startsWith('text/') ||
    /word|sheet|excel|presentation|powerpoint|opendocument|rtf/.test(m)
  )
    return 'document';
  return 'other';
}
