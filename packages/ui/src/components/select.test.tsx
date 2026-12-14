import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Field } from './field';
import { Select } from './select';

const options = [
  { value: 'todo', label: 'To Do' },
  { value: 'doing', label: 'In Progress' },
  { value: 'blocked', label: 'Blocked', disabled: true },
  { value: 'done', label: 'Done' },
];

describe('Select', () => {
  it('shows placeholder and opens on click', async () => {
    const { user } = setup(<Select options={options} aria-label="Status" placeholder="Pick one" />);
    const trigger = screen.getByRole('combobox', { name: 'Status' });
    expect(trigger).toHaveTextContent('Pick one');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(4);
  });

  it('selects with mouse and reports the value', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Select options={options} aria-label="Status" onChange={onChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: 'In Progress' }));
    expect(onChange).toHaveBeenCalledWith('doing');
    expect(screen.getByRole('combobox')).toHaveTextContent('In Progress');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keyboard: ArrowDown opens, arrows move (skipping disabled), Enter picks, focus stays on trigger', async () => {
    const onChange = vi.fn();
    const { user } = setup(
      <Select options={options} aria-label="Status" defaultValue="todo" onChange={onChange} />,
    );
    const trigger = screen.getByRole('combobox');
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-activedescendant', expect.stringMatching(/-o0$/));
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowDown}'); // skips disabled "Blocked"
    expect(screen.getByRole('option', { name: 'Done' })).toHaveClass('is-active');
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('done');
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keyboard: Home/End, Space picks, Escape closes without changing', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Select options={options} aria-label="s" onChange={onChange} />);
    screen.getByRole('combobox').focus();
    await user.keyboard(' ');
    await user.keyboard('{End}');
    expect(screen.getByRole('option', { name: 'Done' })).toHaveClass('is-active');
    await user.keyboard('{Home}');
    expect(screen.getByRole('option', { name: 'To Do' })).toHaveClass('is-active');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await user.keyboard('{Enter}{ArrowDown} ');
    expect(onChange).toHaveBeenCalledWith('doing');
  });

  it('type-ahead changes the value when closed', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Select options={options} aria-label="s" onChange={onChange} />);
    screen.getByRole('combobox').focus();
    await user.keyboard('i');
    expect(onChange).toHaveBeenLastCalledWith('doing');
  });

  it('type-ahead moves the active option when open', async () => {
    const { user } = setup(<Select options={options} aria-label="s" />);
    screen.getByRole('combobox').focus();
    await user.keyboard('{ArrowDown}');
    await user.keyboard('i');
    expect(screen.getByRole('option', { name: 'In Progress' })).toHaveClass('is-active');
  });

  it('does not select disabled options with the mouse', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Select options={options} aria-label="s" onChange={onChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: 'Blocked' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('Tab closes the list; outside press closes it', async () => {
    const { user } = setup(
      <>
        <Select options={options} aria-label="s" />
        <button>after</button>
      </>,
    );
    await user.click(screen.getByRole('combobox'));
    await user.tab();
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('button', { name: 'after' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('is labelled by its Field and exposes invalid state + hidden form value', async () => {
    const { container } = setup(
      <Field label="Status" error="Required">
        <Select options={options} name="status" defaultValue="done" />
      </Field>,
    );
    const trigger = screen.getByRole('combobox', { name: /Status/ });
    expect(trigger).toHaveAttribute('aria-invalid', 'true');
    expect(trigger).toHaveAccessibleDescription('Required');
    expect(container.querySelector('input[type="hidden"][name="status"]')).toHaveValue('done');
  });

  it('disabled select cannot be opened', async () => {
    const { user } = setup(<Select options={options} aria-label="s" disabled />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('works controlled', async () => {
    const { user, rerender } = setup(<Select options={options} aria-label="s" value="todo" />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: 'Done' }));
    expect(screen.getByRole('combobox')).toHaveTextContent('To Do'); // parent did not update
    rerender(<Select options={options} aria-label="s" value="done" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Done');
  });

  it('shows an empty label when there are no options', async () => {
    const { user } = setup(<Select options={[]} aria-label="s" emptyLabel="Nothing" />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByText('Nothing')).toBeInTheDocument();
  });

  it('exposes a test id on the trigger and each option value', async () => {
    const { user } = setup(<Select options={options} aria-label="s" testId="status-select" />);
    const trigger = screen.getByTestId('status-select');
    expect(trigger).toBe(screen.getByRole('combobox'));
    await user.click(trigger);
    expect(screen.getByRole('option', { name: 'Done' })).toHaveAttribute('data-value', 'done');
  });

  it('type-ahead keeps a space inside the word being typed and exposes the value on the trigger', async () => {
    const opts = [
      { value: 'a', label: 'Send a notification' },
      { value: 'b', label: 'Send an email' },
      { value: 'c', label: 'Create task' },
    ];
    const onChange = vi.fn();
    const { user } = setup(<Select options={opts} aria-label="s" onChange={onChange} />);
    const trigger = screen.getByRole('combobox');
    trigger.focus();
    await user.keyboard('Send a ');
    expect(onChange).toHaveBeenLastCalledWith('a');
    expect(trigger).toHaveAttribute('data-value', 'a');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
