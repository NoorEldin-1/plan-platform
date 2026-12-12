import type { ReactNode } from 'react';
import { safeHref, type RichNode } from '@plan/validation';

/**
 * Renders a sanitized comment document as React elements. No `dangerouslySetInnerHTML`: text is always a text
 * node, links go through `safeHref` again (defence in depth, the API already sanitized), and unknown node types
 * render their children only.
 */
export function RichView({ doc }: { doc: RichNode }) {
  return <div className="cm-rich">{renderChildren(doc, 'r')}</div>;
}

function renderChildren(node: RichNode, key: string): ReactNode[] {
  return (node.content ?? []).map((child, i) => renderNode(child, `${key}.${i}`));
}

function renderNode(node: RichNode, key: string): ReactNode {
  switch (node.type) {
    case 'text': {
      let out: ReactNode = node.text ?? '';
      for (const mark of node.marks ?? []) {
        if (mark.type === 'bold') out = <strong>{out}</strong>;
        else if (mark.type === 'italic') out = <em>{out}</em>;
        else if (mark.type === 'strike') out = <s>{out}</s>;
        else if (mark.type === 'code') out = <code>{out}</code>;
        else if (mark.type === 'link') {
          const href = safeHref(mark.attrs.href);
          if (href)
            out = (
              <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                {out}
              </a>
            );
        }
      }
      return <span key={key}>{out}</span>;
    }
    case 'hardBreak':
      return <br key={key} />;
    case 'mention':
      return (
        <span key={key} className="x-mention" data-mention-id={String(node.attrs?.id ?? '')}>
          @{String(node.attrs?.label ?? '')}
        </span>
      );
    case 'paragraph':
      return <p key={key}>{renderChildren(node, key)}</p>;
    case 'heading':
      return node.attrs?.level === 3 ? (
        <h4 key={key}>{renderChildren(node, key)}</h4>
      ) : (
        <h3 key={key}>{renderChildren(node, key)}</h3>
      );
    case 'bulletList':
      return <ul key={key}>{renderChildren(node, key)}</ul>;
    case 'orderedList': {
      const start = Number(node.attrs?.start ?? 1);
      return (
        <ol key={key} start={Number.isInteger(start) ? start : 1}>
          {renderChildren(node, key)}
        </ol>
      );
    }
    case 'listItem':
      return <li key={key}>{renderChildren(node, key)}</li>;
    case 'blockquote':
      return <blockquote key={key}>{renderChildren(node, key)}</blockquote>;
    case 'codeBlock':
      return (
        <pre key={key}>
          <code>{renderChildren(node, key)}</code>
        </pre>
      );
    default:
      return <span key={key}>{renderChildren(node, key)}</span>;
  }
}
