import { capabilitiesFor, type ProviderId } from '@plan/social-connectors';

export type MediaKind = 'image' | 'video' | 'document';

/** `image/*` is an image, `video/*` a video, anything else is a document (never publishable). */
export function kindOfMime(mime: string): MediaKind {
  const m = mime.toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  return 'document';
}

export type IssueCode =
  | 'NO_TARGETS'
  | 'EMPTY_CONTENT'
  | 'ACCOUNT_NOT_CONNECTED'
  | 'ACCOUNT_BRAND_MISMATCH'
  | 'UNKNOWN_CHANNEL'
  | 'PUBLISH_UNSUPPORTED'
  | 'MEDIA_TYPE_NOT_ALLOWED'
  | 'MEDIA_REQUIRED'
  | 'TOO_MANY_MEDIA'
  | 'TEXT_TOO_LONG'
  | 'MEDIA_TOO_LARGE'
  | 'MEDIA_NOT_READY'
  | 'MEDIA_ARCHIVED'
  | 'CAPABILITY_NOT_VERIFIED'
  | 'TEST_MODE_ACCOUNT';

export interface ValidationIssue {
  code: IssueCode;
  /** `error` blocks submission; `warning` is shown only. */
  severity: 'error' | 'warning';
  /** The variant (target account) the issue belongs to; absent for post-level issues. */
  socialAccountId?: string;
  assetId?: string;
}

export interface ValidationAccount {
  id: string;
  provider: string;
  accountType: string;
  status: string;
  brandId: string | null;
  testMode: boolean;
}

export interface ValidationMedia {
  assetId: string;
  kind: MediaKind;
  sizeBytes: number;
  /** Status of the file behind the pinned asset version. */
  fileStatus: string;
  assetArchived: boolean;
}

export interface ValidationVariant {
  socialAccountId: string;
  copy: string;
  media: ValidationMedia[];
}

export interface ValidationInput {
  brandId: string;
  variants: ValidationVariant[];
  accounts: ReadonlyMap<string, ValidationAccount>;
}

/**
 * Validates what each target channel would receive against account ownership (same brand, connected) and the
 * provider capability matrix. Pure; the caller supplies the resolved variants (copy and media already inherited).
 */
export function validateForChannels(input: ValidationInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (input.variants.length === 0) {
    return [{ code: 'NO_TARGETS', severity: 'error' }];
  }
  for (const v of input.variants) {
    const id = v.socialAccountId;
    const add = (code: IssueCode, severity: 'error' | 'warning', assetId?: string): void => {
      issues.push({ code, severity, socialAccountId: id, ...(assetId ? { assetId } : {}) });
    };
    const account = input.accounts.get(id);
    if (!account || account.status !== 'connected') {
      add('ACCOUNT_NOT_CONNECTED', 'error');
      continue;
    }
    if (account.brandId !== input.brandId) add('ACCOUNT_BRAND_MISMATCH', 'error');
    if (account.testMode) add('TEST_MODE_ACCOUNT', 'warning');

    const caps = capabilitiesFor(account.provider as ProviderId, account.accountType);
    if (!caps) {
      add('UNKNOWN_CHANNEL', 'error');
      continue;
    }
    if (caps.capabilities.publish === 'unsupported' || caps.allowedMedia.length === 0) {
      add('PUBLISH_UNSUPPORTED', 'error');
      continue;
    }
    if (caps.capabilities.publish === 'not_verified') add('CAPABILITY_NOT_VERIFIED', 'warning');

    const lim = caps.limits;
    if (v.media.length > lim.maxMedia) add('TOO_MANY_MEDIA', 'error');
    if (lim.maxTextLength !== null && [...v.copy].length > lim.maxTextLength) {
      add('TEXT_TOO_LONG', 'error');
    }
    const hasText = v.copy.trim().length > 0;
    if (!hasText && v.media.length === 0) add('EMPTY_CONTENT', 'error');
    if (v.media.length === 0 && !caps.allowedMedia.includes('text') && hasText) {
      add('MEDIA_REQUIRED', 'error');
    }
    for (const m of v.media) {
      if (m.kind === 'document' || !caps.allowedMedia.includes(m.kind)) {
        add('MEDIA_TYPE_NOT_ALLOWED', 'error', m.assetId);
      }
      const cap =
        m.kind === 'image' ? lim.maxImageBytes : m.kind === 'video' ? lim.maxVideoBytes : null;
      if (cap !== null && m.sizeBytes > cap) add('MEDIA_TOO_LARGE', 'error', m.assetId);
      if (m.fileStatus !== 'clean') add('MEDIA_NOT_READY', 'error', m.assetId);
      if (m.assetArchived) add('MEDIA_ARCHIVED', 'error', m.assetId);
    }
  }
  return issues;
}

export const hasBlockingIssues = (issues: readonly ValidationIssue[]): boolean =>
  issues.some((i) => i.severity === 'error');
