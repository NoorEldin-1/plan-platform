import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { ConfirmDialog, ConfirmProvider, useConfirm, type ConfirmOptions } from './confirm';

function Probe({ opts }: { opts: ConfirmOptions }) {
  const confirm = useConfirm();
  return (
    <button
      onClick={async () => {
        const ok = await confirm(opts);
        document.body.dataset.result = String(ok);
      }}
    >
      go
    </button>
  );
}

const result = () => document.body.dataset.result;

describe('ConfirmDialog', () => {
  it('renders title, text and calls handlers', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { user } = setup(
      <ConfirmDialog
        open
        title="Archive project?"
        text="It becomes read-only."
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Archive project?' })).toBeInTheDocument();
    expect(screen.getByText('It becomes read-only.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('danger uses the danger button', () => {
    setup(
      <ConfirmDialog
        open
        title="Delete?"
        danger
        confirmLabel="Delete"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('btn-danger');
  });

  it('typed word keeps confirm disabled until it matches', async () => {
    const onConfirm = vi.fn();
    const { user } = setup(
      <ConfirmDialog
        open
        title="Delete org"
        typedWord="DELETE"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    const ok = screen.getByRole('button', { name: 'Confirm' });
    const input = screen.getByLabelText('Type DELETE to confirm');
    expect(ok).toBeDisabled();
    await user.type(input, 'DELET');
    expect(ok).toBeDisabled();
    await user.type(input, 'E');
    expect(ok).toBeEnabled();
    await user.keyboard('{Enter}');
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('Enter does not confirm while the word is wrong', async () => {
    const onConfirm = vi.fn();
    const { user } = setup(
      <ConfirmDialog open title="x" typedWord="OK" onConfirm={onConfirm} onCancel={() => {}} />,
    );
    await user.type(screen.getByRole('textbox'), 'no{Enter}');
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe('useConfirm', () => {
  it('resolves true on confirm', async () => {
    delete document.body.dataset.result;
    const { user } = setup(
      <ConfirmProvider>
        <Probe opts={{ title: 'Sign out?' }} />
      </ConfirmProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'go' }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await vi.waitFor(() => expect(result()).toBe('true'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('resolves false on cancel and Escape', async () => {
    delete document.body.dataset.result;
    const { user } = setup(
      <ConfirmProvider>
        <Probe opts={{ title: 'Sure?' }} />
      </ConfirmProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'go' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(result()).toBe('false'));

    delete document.body.dataset.result;
    await user.click(screen.getByRole('button', { name: 'go' }));
    await user.keyboard('{Escape}');
    await vi.waitFor(() => expect(result()).toBe('false'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('typed-word flow through the hook with custom labels; focus returns to the trigger', async () => {
    delete document.body.dataset.result;
    const { user } = setup(
      <ConfirmProvider labels={{ confirm: 'Yes', typePrompt: (w) => `Write ${w}` }}>
        <Probe opts={{ title: 'Delete workspace', typedWord: 'DELETE', danger: true }} />
      </ConfirmProvider>,
    );
    const go = screen.getByRole('button', { name: 'go' });
    await user.click(go);
    expect(screen.getByRole('button', { name: 'Yes' })).toBeDisabled();
    await user.type(screen.getByLabelText('Write DELETE'), 'DELETE');
    await user.click(screen.getByRole('button', { name: 'Yes' }));
    await vi.waitFor(() => expect(result()).toBe('true'));
    expect(go).toHaveFocus();
  });

  it('throws without a provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => setup(<Probe opts={{ title: 'x' }} />)).toThrow(/ConfirmProvider/);
    spy.mockRestore();
  });
});
