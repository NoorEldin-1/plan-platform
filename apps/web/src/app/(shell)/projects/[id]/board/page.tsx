import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ProjectViewPage } from '../../../../../components/project-views/view-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('projectViews.kinds');
  return { title: t('board') };
}

export default function ProjectBoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ProjectViewPage kind="board" params={params} searchParams={searchParams} />;
}
