'use client';

import { useTranslations } from 'next-intl';
import { useEffect, type ReactNode } from 'react';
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
  useEffect(() => {
    // On the document: right after a menu closes, the focus may be outside the panel.
    const onKeyDown = (e: KeyboardEvent) => {
      // Escape first belongs to what is open: a message being edited, a menu, a dialog (the people list stops it
      // itself). `defaultPrevented` says nothing here: the editor sets it on every Escape.
      if (e.key !== 'Escape' || e.isComposing) return;
      const at = e.target instanceof Element ? e.target : null;
      if (at?.closest('.ch-m .ch-editor, [role="menu"], [role="dialog"], [role="alertdialog"]'))
        return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  return (
    <aside className="ch-side" aria-label={title} data-testid={testId}>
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
