import { redirect } from 'next/navigation';

export default function OrganizationIndex(): never {
  redirect('/organization/members');
}
