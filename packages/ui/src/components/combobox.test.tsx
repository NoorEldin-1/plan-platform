import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Combobox } from './combobox';

const OPTIONS = [{ value: 'task.status' }, { value: 'task.priority' }, { value: 'project.code' }];

describe('Combobox', () => {
  it('opens with every suggestion, filters while typing and keeps free text', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Combobox aria-label="Path" options={OPTIONS} onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Path' });
    await user.click(input);
    expect(screen.getAllByRole('option')).toHaveLength(3);
    await user.type(input, 'prio');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['task.priority']);
    expect(onChange).toHaveBeenLastCalledWith('prio');
    await user.clear(input);
    await user.type(input, 'custom.path');
    expect(screen.getByText('No suggestions')).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith('custom.path');
  });

  it('arrows highlight, Enter picks, Escape closes without picking', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Combobox aria-label="Path" options={OPTIONS} onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Path' });
    input.focus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(input).toHaveAttribute('aria-activedescendant', expect.stringMatching(/-o1$/));
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('task.priority');
    expect(input).toHaveValue('task.priority');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input).toHaveValue('task.priority');
  });

  it('a mouse pick fills the input, and Tab just leaves the field', async () => {
    const { user } = setup(
      <>
        <Combobox aria-label="Path" options={OPTIONS} />
        <button type="button">Next</button>
      </>,
    );
    const input = screen.getByRole('combobox', { name: 'Path' });
    await user.click(input);
    await user.click(screen.getByRole('option', { name: 'project.code' }));
    expect(input).toHaveValue('project.code');
    await user.click(input);
    await user.tab();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
  });

  it('required blocks submit while empty and posts the text', async () => {
    const onSubmit = vi.fn();
    const { user } = setup(
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(new FormData(e.currentTarget).get('path'));
        }}
      >
        <Combobox aria-label="Path" name="path" required options={OPTIONS} />
        <button type="submit">Save</button>
      </form>,
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).not.toHaveBeenCalled();
    await user.type(screen.getByRole('combobox', { name: 'Path' }), 'a.b');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledWith('a.b');
  });
});
