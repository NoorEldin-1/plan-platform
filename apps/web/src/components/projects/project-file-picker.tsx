'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button, Icon } from '@plan/ui';
import '../files/files.css';

export const MAX_PROJECT_FILES = 20;

/** Files chosen before the project exists: they are kept in the browser and uploaded once it is created. */
export function ProjectFilePicker({
  files,
  onChange,
}: {
  files: File[];
  onChange: (files: File[]) => void;
}) {
  const t = useTranslations('projects.wizard.files');
  const tf = useTranslations('files');
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const add = (list: FileList) => {
    const same = (a: File, b: File) => a.name === b.name && a.size === b.size;
    const next = Array.from(list).filter((x) => !files.some((y) => same(x, y)));
    onChange([...files, ...next].slice(0, MAX_PROJECT_FILES));
  };
  return (
    <fieldset className="pj-fs pj-files" data-testid="project-file-picker">
      <legend>{t('title')}</legend>
      <button
        type="button"
        className={`x-drop${drag ? ' is-drag' : ''}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          add(e.dataTransfer.files);
        }}
      >
        <span className="x-drop-ico" aria-hidden="true">
          <Icon name="upload" size={20} />
        </span>
        <span className="x-drop-t">
          <b>{tf('drop')}</b> {tf('or')} <u>{tf('browse')}</u>
        </span>
        <span className="x-drop-h">{t('hint', { max: MAX_PROJECT_FILES })}</span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="project-files-input"
        onChange={(e) => {
          if (e.target.files) add(e.target.files);
          e.target.value = '';
        }}
      />
      {files.length ? (
        <ul className="x-files" aria-label={tf('selected')}>
          {files.map((file) => (
            <li className="x-file" key={`${file.name}-${file.size}`} data-testid="picked-file">
              <span className="x-file-ico" aria-hidden="true">
                <Icon name="file" size={18} />
              </span>
              <span className="x-file-main">
                <span className="x-file-n">{file.name}</span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="x"
                aria-label={t('remove', { name: file.name })}
                onClick={() => onChange(files.filter((x) => x !== file))}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </fieldset>
  );
}
