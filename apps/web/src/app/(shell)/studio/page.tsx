import { redirect } from 'next/navigation';

/** The reference's entry point is the dashboard; `/studio` only forwards to it. */
export default function StudioIndexPage() {
  redirect('/studio/dashboard');
}
