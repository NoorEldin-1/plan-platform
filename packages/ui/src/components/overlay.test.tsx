import { screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Drawer, Modal } from './overlay';

function Harness({ kind = 'modal' as 'modal' | 'drawer', dismissible = true }) {
  const [open, setOpen] = useState(false);
  const C = kind === 'modal' ? Modal : Drawer;
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <C
        open={open}
        onClose={() => setOpen(false)}
        title="New task"
        dismissible={dismissible}
        footer={<button>Save</button>}
      >
        <input aria-label="Title" />
      </C>
    </>
  );
}

describe.each([['modal'], ['drawer']] as const)('%s', (kind) => {
  it('opens as an accessible dialog, focuses inside, and traps Tab', async () => {
    const { user } = setup(<Harness kind={kind} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const dlg = screen.getByRole('dialog', { name: 'New task' });
    expect(dlg).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText('Title')).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Title')).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
  });

  it('Escape closes and focus returns to the opener', async () => {
    const { user } = setup(<Harness kind={kind} />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('close button and backdrop close it', async () => {
    const { user } = setup(<Harness kind={kind} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByRole('dialog').parentElement! });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('non-dismissible ignores Escape and backdrop', async () => {
    const { user } = setup(<Harness kind={kind} dismissible={false} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByRole('dialog').parentElement! });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('Modal', () => {
  it('uses a heading as its name and calls onClose once per Escape', async () => {
    const onClose = vi.fn();
    const { user } = setup(
      <Modal open onClose={onClose} title="Rename">
        body
      </Modal>,
    );
    expect(screen.getByRole('heading', { name: 'Rename' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape runs the newest closing callback, not the one of the first render', async () => {
    const drop = vi.fn();
    const ask = vi.fn();
    function Form() {
      const [words, setWords] = useState('');
      return (
        <Modal open onClose={words ? ask : drop} title="Post">
          <input aria-label="Words" value={words} onChange={(e) => setWords(e.target.value)} />
        </Modal>
      );
    }
    const { user } = setup(<Form />);
    await user.type(screen.getByLabelText('Words'), 'Half a thought');
    expect(screen.getByLabelText('Words')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(drop).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape from a field whose list is always shown, not from one with an open popup', async () => {
    const onClose = vi.fn();
    const { user } = setup(
      <Modal open onClose={onClose} title="Find">
        <input role="combobox" aria-label="popup" aria-controls="a" aria-expanded />
        <input
          role="combobox"
          aria-label="shown"
          aria-controls="b"
          aria-expanded
          data-always-open
        />
      </Modal>,
    );
    await user.click(screen.getByLabelText('popup'));
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText('shown'));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when closed', () => {
    setup(
      <Modal open={false} onClose={() => {}} title="x">
        y
      </Modal>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
