import { redirect } from 'next/navigation';

export default async function ProjectIndex({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/projects/${encodeURIComponent((await params).id)}/overview`);
}
