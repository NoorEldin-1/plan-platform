import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getSession } from '../../../lib/session';
import { SelectOrganizationView } from './select-organization-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('orgs');
  return { title: t('title') };
}

export default async function SelectOrganizationPage() {
  const session = await getSession();
  return <SelectOrganizationView organizations={session.organizations} currentId={session.organization.id} isOwner={session.role === 'owner'} />;
}
