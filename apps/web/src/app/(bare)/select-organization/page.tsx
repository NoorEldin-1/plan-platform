import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getIdentityContext } from '../../../lib/session';
import { SelectOrganizationView } from './select-organization-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('orgs');
  return { title: t('title') };
}

export default async function SelectOrganizationPage() {
  const identity = await getIdentityContext();
  return (
    <SelectOrganizationView
      organizations={identity.organizations}
      currentId={identity.currentId}
      isOwner={identity.isOwner}
      {...(identity.csrfToken ? { csrfToken: identity.csrfToken } : {})}
    />
  );
}
