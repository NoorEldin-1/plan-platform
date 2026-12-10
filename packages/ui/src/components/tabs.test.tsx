import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Segmented } from './segmented';
import { Tabs } from './tabs';

const items = [
  { id: 'a', label: 'Overview', content: <p>panel a</p> },
  { id: 'b', label: 'Tasks', content: <p>panel b</p> },
  { id: 'c', label: 'Locked', content: <p>panel c</p>, disabled: true },
  { id: 'd', label: 'Files', content: <p>panel d</p> },
];

describe('Tabs', () => {
  it('renders tablist, selected tab and its panel only', () => {
    setup(<Tabs items={items} aria-label="Sections" />);
    expect(screen.getByRole('tablist', { name: 'Sections' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('panel a');
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Overview');
  });

  it('roving tabindex: only the selected tab is in the tab order', () => {
    setup(<Tabs items={items} />);
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveAttribute('tabindex', '-1');
  });

  it('click selects and notifies', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Tabs items={items} onChange={onChange} />);
    await user.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('panel b');
  });

  it('arrow keys, Home and End move focus + selection, skipping disabled and wrapping', async () => {
    const { user } = setup(<Tabs items={items} />);
    screen.getByRole('tab', { name: 'Overview' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('panel d');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveFocus();
  });

  it('mirrors arrows in RTL', async () => {
    document.documentElement.dir = 'rtl';
    const { user } = setup(<Tabs items={items} />);
    screen.getByRole('tab', { name: 'Overview' }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Tasks' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
  });

  it('is controllable', async () => {
    const { user, rerender } = setup(<Tabs items={items} value="a" />);
    await user.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(screen.getByRole('tabpanel')).toHaveTextContent('panel a');
    rerender(<Tabs items={items} value="b" />);
    expect(screen.getByRole('tabpanel')).toHaveTextContent('panel b');
  });
});

describe('Segmented', () => {
  const segs = [
    { value: 'day', label: 'Day' },
    { value: 'week', label: 'Week' },
    { value: 'month', label: 'Month' },
  ];

  it('marks the active segment with aria-pressed', () => {
    setup(<Segmented items={segs} defaultValue="week" aria-label="Period" />);
    expect(screen.getByRole('group', { name: 'Period' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Day' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('changes by click and keyboard activation', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Segmented items={segs} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'Month' }));
    expect(onChange).toHaveBeenCalledWith('month');
    expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'true');
    screen.getByRole('button', { name: 'Day' }).focus();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('day');
  });
});
