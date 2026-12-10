import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoginView } from './login-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('login');
  return { title: t('title') };
}

export default function LoginPage() {
  return <LoginView />;
}
