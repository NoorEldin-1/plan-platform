'use client';

import {
  createContext,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon } from '../lib/icon';
import { Button } from './button';
import { Modal } from './overlay';

export interface ConfirmOptions {
  title: string;
  text?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Type-to-confirm: the confirm button stays disabled until this exact word is typed. */
  typedWord?: string;
}

export interface ConfirmLabels {
  confirm: string;
  cancel: string;
  close: string;
  /** Prompt shown above the input, e.g. "Type DELETE to confirm". */
  typePrompt: (word: string) => string;
}

const defaultLabels: ConfirmLabels = {
  confirm: 'Confirm',
  cancel: 'Cancel',
  close: 'Close',
  typePrompt: (w) => `Type ${w} to confirm`,
};

export interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  labels?: Partial<ConfirmLabels>;
}

/** Reference confirmation dialog: icon + text (+ type-to-confirm), Cancel / confirm. Escape and backdrop cancel. */
export function ConfirmDialog({
  open,
  title,
  text,
  confirmLabel,
  cancelLabel,
  danger,
  typedWord,
  onConfirm,
  onCancel,
  labels,
}: ConfirmDialogProps) {
  const l = { ...defaultLabels, ...labels };
  const [typed, setTyped] = useState('');
  const inputId = `ct${useId().replace(/:/g, '')}`;
  const matches = !typedWord || typed.trim() === typedWord;
  const confirm = () => matches && onConfirm();
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      closeLabel={l.close}
      width="480px"
      footer={
        <>
          <Button onClick={onCancel}>{cancelLabel ?? l.cancel}</Button>
          <Button
            variant={danger ? 'danger' : 'dark'}
            disabled={!matches}
            onClick={confirm}
            data-ok
          >
            {confirmLabel ?? l.confirm}
          </Button>
        </>
      }
    >
      <div className="confirm-row">
        <span className="state">
          <span className="ico" style={{ color: `var(--${danger ? 'red' : 'ink'})` }}>
            <Icon name={danger ? 'alert' : 'info'} size={20} />
          </span>
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          {text ? (
            <p className="muted" style={{ margin: '2px 0 10px' }}>
              {text}
            </p>
          ) : null}
          {typedWord ? (
            <div className="field">
              <label className="label" htmlFor={inputId}>
                {l.typePrompt(typedWord)}
              </label>
              <input
                id={inputId}
                className="input"
                autoComplete="off"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    confirm();
                  }
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;
const ConfirmContext = createContext<ConfirmFn | null>(null);

/** `const confirm = useConfirm(); if (await confirm({ title, danger, typedWord })) { ... }` */
export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used inside <ConfirmProvider>');
  return ctx;
}

export function ConfirmProvider({
  children,
  labels,
}: {
  children: ReactNode;
  labels?: Partial<ConfirmLabels>;
}) {
  const [state, setState] = useState<{ options: ConfirmOptions; key: number } | null>(null);
  const [open, setOpen] = useState(false);
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const keyRef = useRef(0);

  const confirm = useCallback<ConfirmFn>((options) => {
    // A pending confirm that is superseded counts as cancelled.
    resolver.current?.(false);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setState({ options, key: ++keyRef.current });
      setOpen(true);
    });
  }, []);

  const settle = (v: boolean) => {
    resolver.current?.(v);
    resolver.current = null;
    setOpen(false);
  };

  const value = useMemo(() => confirm, [confirm]);
  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {state ? (
        <ConfirmDialog
          key={state.key}
          open={open}
          {...state.options}
          labels={labels}
          onConfirm={() => settle(true)}
          onCancel={() => settle(false)}
        />
      ) : null}
    </ConfirmContext.Provider>
  );
}
