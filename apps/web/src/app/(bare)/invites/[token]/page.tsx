import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getInviteContext } from '../_lib/api.server';
import type { PreviewResult } from '../_lib/api';
import { deriveScreen } from '../_lib/state';
import { isRegistrationEnabled } from '../../../../lib/auth/registration';
import { InviteView } from '../../../../components/invitations/invite-view';

// Per-request: the page depends on the invitation's live state and on who is signed in.
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invites');
  return {
    title: t('title'),
    // The token is a credential in the URL: keep it out of search indexes and Referer headers.
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const context = await getInviteContext();
  const preview: PreviewResult = context
    ? await context.api.preview(token)
    : { kind: 'unavailable' };
  const viewer = context?.viewer ?? null;
  const screen = deriveScreen(preview, viewer);

  return (
    <InviteView
      token={token}
      initialScreen={screen}
      preview={preview.kind === 'ok' ? preview.preview : null}
      viewer={viewer ? { email: viewer.email, csrfToken: viewer.csrfToken } : null}
      signedIn={Boolean(context?.accessToken)}
      registrationEnabled={isRegistrationEnabled()}
    />
  );
}
