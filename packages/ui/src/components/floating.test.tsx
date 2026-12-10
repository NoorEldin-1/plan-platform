import { act, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Menu } from './menu';
import { Popover } from './popover';
import { Tooltip } from './tooltip';

describe('Tooltip', () => {
  it('shows on hover and focus, links via aria-describedby, hides on blur/leave', async () => {
    const { user } = setup(
      <Tooltip content="Collapse sidebar">
        <button>Toggle</button>
      </Tooltip>,
    );
    const b = screen.getByRole('button', { name: 'Toggle' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.hover(b);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Collapse sidebar');
    expect(b).toHaveAccessibleDescription('Collapse sidebar');
    await user.unhover(b);
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.tab();
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.tab();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('Escape dismisses while focused', async () => {
    const { user } = setup(
      <Tooltip content="Hint">
        <button>x</button>
      </Tooltip>,
    );
    await user.tab();
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('respects hover delay', () => {
    vi.useFakeTimers();
    try {
      setup(
        <Tooltip content="Later" delay={300}>
          <button>x</button>
        </Tooltip>,
      );
      fireEvent.mouseEnter(screen.getByRole('button'));
      act(() => void vi.advanceTimersByTime(100));
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseLeave(screen.getByRole('button'));
      act(() => void vi.advanceTimersByTime(500));
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.mouseEnter(screen.getByRole('button'));
      act(() => void vi.advanceTimersByTime(350));
      expect(screen.getByRole('tooltip')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Popover', () => {
  it('toggles on trigger, exposes aria state, closes with Escape and restores focus', async () => {
    const { user } = setup(
      <Popover trigger={<button>Filters</button>} label="Filters panel">
        <button>Apply</button>
      </Popover>,
    );
    const trigger = screen.getByRole('button', { name: 'Filters' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'Filters panel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('closes on outside press', async () => {
    const { user } = setup(
      <>
        <Popover trigger={<button>Open</button>}>
          <p>content</p>
        </Popover>
        <button>outside</button>
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('supports controlled open', async () => {
    const onOpenChange = vi.fn();
    const { user, rerender } = setup(
      <Popover trigger={<button>T</button>} open={false} onOpenChange={onOpenChange}>
        <p>c</p>
      </Popover>,
    );
    await user.click(screen.getByRole('button', { name: 'T' }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(
      <Popover trigger={<button>T</button>} open onOpenChange={onOpenChange}>
        <p>c</p>
      </Popover>,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('Menu', () => {
  const build = (onA = vi.fn(), onB = vi.fn()) => (
    <Menu
      label="Actions"
      trigger={<button>More</button>}
      items={[
        { id: 'a', label: 'Edit', onSelect: onA },
        { type: 'separator', id: 's' },
        { id: 'x', label: 'Archive', disabled: true },
        { id: 'b', label: 'Delete', danger: true, onSelect: onB },
      ]}
    />
  );

  it('opens with click, focuses the first item, closes on Escape and restores focus', async () => {
    const { user } = setup(build());
    const t = screen.getByRole('button', { name: 'More' });
    expect(t).toHaveAttribute('aria-haspopup', 'menu');
    await user.click(t);
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(t).toHaveFocus();
  });

  it('ArrowDown on the trigger opens it; arrows rove skipping disabled and wrap; Enter selects', async () => {
    const onA = vi.fn();
    const onB = vi.fn();
    const { user } = setup(build(onA, onB));
    screen.getByRole('button', { name: 'More' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onB).toHaveBeenCalledTimes(1);
    expect(onA).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('ArrowUp on the trigger opens on the last item; Home/End; type-ahead', async () => {
    const { user } = setup(build());
    screen.getByRole('button', { name: 'More' }).focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('e');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
  });

  it('disabled items are aria-disabled and do not activate', async () => {
    const { user } = setup(build());
    await user.click(screen.getByRole('button', { name: 'More' }));
    const arch = screen.getByRole('menuitem', { name: 'Archive' });
    expect(arch).toHaveAttribute('aria-disabled', 'true');
    await user.click(arch);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('Tab closes the menu; outside click closes it', async () => {
    const { user } = setup(
      <>
        {build()}
        <button>after</button>
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.tab();
    expect(screen.queryByRole('menu')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('button', { name: 'after' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('renders radio items with aria-checked and link items', async () => {
    const { user } = setup(
      <Menu
        trigger={<button>Org</button>}
        items={[
          { id: 'o1', label: 'Nile', checked: true },
          { id: 'o2', label: 'Atlas', checked: false },
          { id: 'all', label: 'All', href: '/select-organization' },
        ]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Org' }));
    expect(screen.getByRole('menuitemradio', { name: 'Nile' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('menuitemradio', { name: 'Atlas' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('menuitem', { name: 'All' })).toHaveAttribute(
      'href',
      '/select-organization',
    );
  });
});
