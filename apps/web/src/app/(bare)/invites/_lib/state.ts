import { obviouslyDifferentAccount, type InvitePreview, type PreviewResult } from './api';

/** Every screen the invitation page can show. */
export type InviteScreen =
  | 'accept' // pending, signed in as (what looks like) the invited address
  | 'signin' // pending, signed out
  | 'wrong' // pending, signed in as somebody else
  | 'expired'
  | 'revoked'
  | 'used'
  | 'notfound'
  | 'unavailable'
  | 'member'
  | 'unverified'
  | 'joined';

export interface ViewerInfo {
  email: string;
}

/** Initial screen, derived on the server from the public preview and who (if anyone) is signed in. */
export function deriveScreen(preview: PreviewResult, viewer: ViewerInfo | null): InviteScreen {
  if (preview.kind === 'not_found') return 'notfound';
  if (preview.kind === 'unavailable') return 'unavailable';
  const p: InvitePreview = preview.preview;
  if (p.status === 'expired') return 'expired';
  if (p.status === 'revoked') return 'revoked';
  if (p.status === 'accepted') return 'used';
  if (!viewer) return 'signin';
  return obviouslyDifferentAccount(viewer.email, p.email) ? 'wrong' : 'accept';
}

/** Screen for an API error code returned by the accept call; `null` means "show a generic error". */
export function screenForAcceptError(code: string): InviteScreen | null {
  switch (code) {
    case 'INVITATION_EMAIL_MISMATCH':
      return 'wrong';
    case 'EMAIL_NOT_VERIFIED':
      return 'unverified';
    case 'ALREADY_MEMBER':
      return 'member';
    case 'INVITATION_EXPIRED':
      return 'expired';
    case 'INVITATION_REVOKED':
    case 'ORGANIZATION_UNAVAILABLE':
      return 'revoked';
    case 'INVITATION_ALREADY_USED':
      return 'used';
    case 'INVITATION_NOT_FOUND':
      return 'notfound';
    default:
      return null;
  }
}
