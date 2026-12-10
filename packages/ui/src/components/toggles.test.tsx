import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { Checkbox, Radio, RadioGroup, Switch } from './toggles';

describe('Checkbox', () => {
  it('toggles with click and Space and reports change', async () => {
    const onChange = vi.fn();
    const { user } = setup(<Checkbox label="Remember me" onChange={onChange} />);
    const cb = screen.getByRole('checkbox', { name: 'Remember me' });
    await user.click(cb);
    expect(cb).toBeChecked();
    cb.focus();
    await user.keyboard(' ');
    expect(cb).not.toBeChecked();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('supports indeterminate and disabled', () => {
    setup(<Checkbox label="All" indeterminate disabled />);
    const cb = screen.getByRole('checkbox', { name: 'All' }) as HTMLInputElement;
    expect(cb.indeterminate).toBe(true);
    expect(cb).toBeDisabled();
  });

  it('shows an error linked via aria-describedby', () => {
    setup(<Checkbox label="Terms" error="Accept the terms" />);
    const cb = screen.getByRole('checkbox', { name: 'Terms' });
    expect(cb).toHaveAttribute('aria-invalid', 'true');
    expect(cb).toHaveAccessibleDescription('Accept the terms');
  });
});

describe('Switch', () => {
  it('has role switch and toggles by keyboard', async () => {
    const { user } = setup(<Switch label="Notifications" />);
    const sw = screen.getByRole('switch', { name: 'Notifications' });
    expect(sw).not.toBeChecked();
    await user.tab();
    expect(sw).toHaveFocus();
    await user.keyboard(' ');
    expect(sw).toBeChecked();
    await user.keyboard(' ');
    expect(sw).not.toBeChecked();
  });
});

describe('RadioGroup', () => {
  const ui = (onChange?: (v: string) => void) => (
    <RadioGroup aria-label="Priority" defaultValue="normal" onChange={onChange}>
      <Radio value="low" label="Low" />
      <Radio value="normal" label="Normal" />
      <Radio value="high" label="High" />
    </RadioGroup>
  );

  it('exposes a radiogroup with one checked radio', () => {
    setup(ui());
    expect(screen.getByRole('radiogroup', { name: 'Priority' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Normal' })).toBeChecked();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  });

  it('selects with click and reports the value', async () => {
    const onChange = vi.fn();
    const { user } = setup(ui(onChange));
    await user.click(screen.getByRole('radio', { name: 'High' }));
    expect(screen.getByRole('radio', { name: 'High' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Normal' })).not.toBeChecked();
    expect(onChange).toHaveBeenCalledWith('high');
  });

  it('arrow keys move the selection inside the group', async () => {
    const onChange = vi.fn();
    const { user } = setup(ui(onChange));
    screen.getByRole('radio', { name: 'Normal' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('radio', { name: 'High' })).toBeChecked();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('radio', { name: 'Low' })).toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith('low');
  });

  it('throws outside a group', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => setup(<Radio value="a" label="A" />)).toThrow(/RadioGroup/);
    spy.mockRestore();
  });
});
