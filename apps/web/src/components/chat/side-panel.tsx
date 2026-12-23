'use client';

import { useTranslations } from 'next-intl';
import type { KeyboardEvent, ReactNode } from 'react';
import { Button, Icon } from '@plan/ui';

/** The third column: a thread, or a way to find something in the conversation. */
export function SidePanel({
  title,
  onClose,
  testId,
  children,
}: {
  title: string;
  onClose(): void;
  testId: string;
  children: ReactNode;
}) {
  const t = useTranslations('chat');
  const onKeyDown = (e: KeyboardEvent) => {
    // Escape first belongs to what is open inside: the people list, a message being edited.
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if ((e.target as Element).closest('.ch-m .ch-editor')) return;
    e.stopPropagation();
    onClose();
  };
  return (
    <aside className="ch-side" aria-label={title} data-testid={testId} onKeyDown={onKeyDown}>
      <header className="ch-head">
        <Button
          variant="ghost"
          iconOnly
          className="ch-back"
          aria-label={t('back')}
          onClick={onClose}
        >
          <Icon name="chevLeft" size={20} flip />
        </Button>
        <div className="ch-head-text">
          <h2>{title}</h2>
        </div>
        <Button
          variant="ghost"
          iconOnly
          icon="x"
          className="ch-side-x"
          aria-label={t('close')}
          title={t('close')}
          onClick={onClose}
        />
      </header>
      {children}
    </aside>
  );
}
