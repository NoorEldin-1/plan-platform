import { createHash } from 'node:crypto';

/** One media file of a frozen variant: exactly the asset version and bytes (checksum) that were submitted. */
export interface SnapshotMedia {
  assetId: string;
  assetVersionId: string;
  versionNo: number;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  kind: 'image' | 'video' | 'document';
}

export interface SnapshotVariant {
  socialAccountId: string;
  provider: string;
  accountType: string;
  accountName: string;
  /** The resolved copy (the variant's own or the inherited caption). */
  copy: string;
  media: SnapshotMedia[];
}

export interface ContentSnapshot {
  schema: 1;
  postId: string;
  brandId: string;
  revision: number;
  title: string;
  brief: string | null;
  caption: string;
  variants: SnapshotVariant[];
}

/** JSON with sorted object keys, so equal content always serializes to the same bytes. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export function hashSnapshot(snapshot: ContentSnapshot): string {
  return createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
}

/** Orders variants (by account) so the same content always yields the same snapshot and hash. */
export function buildSnapshot(input: Omit<ContentSnapshot, 'schema'>): ContentSnapshot {
  return {
    schema: 1,
    ...input,
    variants: [...input.variants]
      .sort((a, b) => a.socialAccountId.localeCompare(b.socialAccountId))
      .map((v) => ({ ...v })),
  };
}
