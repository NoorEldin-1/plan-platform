import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { isRegistrationEnabled } from '../../../lib/auth/registration';
import { LoginView, type LoginErrorParam } from './login-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('login');
  return { title: t('title') };
}

const ERRORS: readonly LoginErrorParam[] = ['expired', 'state', 'denied', 'failed', 'unavailable'];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  const value = Array.isArray(error) ? error[0] : error;
  const known = ERRORS.find((e) => e === value);
  return (
    <LoginView registrationEnabled={isRegistrationEnabled()} {...(known ? { error: known } : {})} />
  );
}
