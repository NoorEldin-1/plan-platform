import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@plan/ui';
import {
  snippetParts,
  type DocumentStatus,
  type Folder,
  type KnowledgeDocument,
  type SearchHit,
} from '../../lib/api/knowledge';
import { getFormat } from '../../lib/server-format';
import './knowledge.css';

const statusTone = (s: DocumentStatus): 'green' | 'amber' | 'gray' | 'dark' =>
  s === 'published' ? 'green' : s === 'in_review' ? 'amber' : s === 'archived' ? 'gray' : 'dark';

/** Folders of the caller's readable departments, indented by depth. */
export async function FolderTree({
  folders,
  current,
}: {
  folders: Folder[];
  current: string | null;
}) {
  const t = await getTranslations('knowledge');
  const byParent = new Map<string | null, Folder[]>();
  for (const f of folders) {
    const key = f.parentId && folders.some((x) => x.id === f.parentId) ? f.parentId : null;
    byParent.set(key, [...(byParent.get(key) ?? []), f]);
  }
  const rows: { f: Folder; depth: number }[] = [];
  const walk = (parent: string | null, depth: number): void => {
    for (const f of byParent.get(parent) ?? []) {
      rows.push({ f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return (
    <nav aria-label={t('folders')}>
      <ul className="kb-folders" data-testid="folder-tree">
        <li>
          <Link href="/knowledge" aria-current={current === null ? 'page' : undefined}>
            {t('allDocuments')}
          </Link>
        </li>
        {rows.map(({ f, depth }) => (
          <li key={f.id} style={{ paddingInlineStart: depth * 14 }}>
            <Link
              href={`/knowledge?folder=${f.id}`}
              aria-current={current === f.id ? 'page' : undefined}
              dir="auto"
            >
              {f.name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export async function DocumentList({ items }: { items: KnowledgeDocument[] }) {
  const t = await getTranslations('knowledge');
  const f = await getFormat();
  return (
    <ul className="kb-list" data-testid="document-list">
      {items.map((d) => (
        <li key={d.id} data-testid="document-row">
          <div className="row between wrap">
            <Link href={`/knowledge/${d.id}`} dir="auto">
              <b>{d.title}</b>
            </Link>
            <span className="row gap-sm">
              <Badge>{t(`kind.${d.kind}`)}</Badge>
              <Badge tone={statusTone(d.status)}>{t(`status.${d.status}`)}</Badge>
            </span>
          </div>
          {d.excerpt ? (
            <p className="muted" dir="auto">
              {d.excerpt}
            </p>
          ) : null}
          <div className="muted">
            <span dir="auto">{d.author.displayName}</span> · {f.dateLong(d.updatedAt)}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Search hits: the snippet is plain text with `<<match>>` markers, rendered as <mark>, never as HTML. */
export async function SearchResults({ hits }: { hits: SearchHit[] }) {
  const t = await getTranslations('knowledge');
  return (
    <ul className="kb-list" data-testid="search-results" aria-label={t('results')}>
      {hits.map((h) => (
        <li key={h.id} className="kb-hit" data-testid="search-hit">
          <Link href={`/knowledge/${h.id}`} dir="auto">
            <b>{h.title}</b>
          </Link>{' '}
          <Badge tone={statusTone(h.status)}>{t(`status.${h.status}`)}</Badge>
          <p className="muted" dir="auto">
            {snippetParts(h.snippet).map((p, i) =>
              p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}
