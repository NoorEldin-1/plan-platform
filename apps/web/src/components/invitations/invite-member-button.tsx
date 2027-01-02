'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@plan/ui';
import { usePermissions } from '../../lib/session-context';
import { InviteMemberDialog, type InviteRole, type InviteTarget } from './invite-member-dialog';

export interface InviteMemberButtonProps {
  roles: readonly InviteRole[];
  departments: readonly InviteTarget[];
  workspaces?: readonly InviteTarget[];
  /** False when guest and client invitations are turned off for the organization. */
  allowGuests?: boolean;
}

/**
 * "Invite member" action of the members page: opens {@link InviteMemberDialog}, which calls the real invitations API
 * (`POST /organizations/:id/invitations`) through its server action. Hidden without `member.invite`; the API
 * re-checks the permission at the scope the invitee lands in.
 */
export function InviteMemberButton({
  roles,
  departments,
  workspaces,
  allowGuests = true,
}: InviteMemberButtonProps) {
  const t = useTranslations('org.members');
  const { can } = usePermissions();
  const [open, setOpen] = useState(false);
  if (!can('member.invite')) return null;
  return (
    <>
      <Button variant="dark" icon="plus" id="invite-member" onClick={() => setOpen(true)}>
        {t('invite')}
      </Button>
      <InviteMemberDialog
        open={open}
        onClose={() => setOpen(false)}
        roles={roles}
        departments={departments}
        allowGuests={allowGuests}
        byOwner={can('org.transfer_ownership')}
        {...(workspaces ? { workspaces } : {})}
      />
    </>
  );
}
