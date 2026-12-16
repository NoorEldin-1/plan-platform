import type { Metadata } from 'next';
import { getLocale } from 'next-intl/server';
import { GuideView } from './guide-view';
import './guide.css';

export async function generateMetadata(): Promise<Metadata> {
  const ar = (await getLocale()) === 'ar';
  return { title: ar ? 'دليل الاستخدام' : 'User guide' };
}

/** Public user guide: no sign-in needed, so it lives outside the (shell) route group. */
export default function GuidePage() {
  return <GuideView />;
}
