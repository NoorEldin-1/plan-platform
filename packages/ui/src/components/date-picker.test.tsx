import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setup } from '../test/utils';
import { addDays, addMonths, parseTime, validISO } from '../lib/date';
import { Modal } from './overlay';
import { DatePicker, DateTimePicker, TimeField } from './date-picker';
import { Field } from './field';

afterEach(() => {
  document.documentElement.dir = 'ltr';
  document.documentElement.lang = 'en';
});

describe('date helpers', () => {
  it('validates, adds days and clamps months', () => {
    expect(validISO('2026-12-14')).toBe(true);
    expect(validISO('2026-02-30')).toBe(false);
    expect(validISO('nope')).toBe(false);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-15', -2)).toBe('2025-11-15');
  });
  it('parses loose time input', () => {
    expect(parseTime('9')).toBe('09:00');
    expect(parseTime('930')).toBe('09:30');
    expect(parseTime('9:30 pm')).toBe('21:30');
    expect(parseTime('12am')).toBe('00:00');
    expect(parseTime('٠٩:٣٠')).toBe('09:30');
    expect(parseTime('25:00')).toBeNull();
    expect(parseTime('9:75')).toBeNull();
    expect(parseTime('abc')).toBeNull();
  });
});

describe('DatePicker', () => {
  it('shows the placeholder, then the formatted value', async () => {
    const { rerender } = setup(<DatePicker aria-label="Due" />);
    expect(screen.getByRole('button', { name: /Due/ })).toHaveTextContent('Pick a date');
    rerender(<DatePicker aria-label="Due" value="2026-12-14" />);
    expect(screen.getByRole('button', { name: /Due/ })).toHaveTextContent('Dec 14, 2026');
  });

  it('opens a calendar, picks a day with the mouse, reports ISO and closes', async () => {
    const onChange = vi.fn();
    const { user } = setup(<DatePicker aria-label="Due" value="2026-12-14" onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: /Due/ }));
    const dialog = screen.getByRole('dialog', { name: 'Choose date' });
    expect(within(dialog).getByRole('grid')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('gridcell', { name: /December 18, 2026/ }));
    expect(onChange).toHaveBeenCalledWith('2026-12-18');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /Due/ })).toHaveFocus();
  });

  it('keyboard: ArrowDown opens on the selected day, arrows move, Enter picks, Escape closes', async () => {
    const onChange = vi.fn();
    const { user } = setup(<DatePicker aria-label="Due" value="2026-12-14" onChange={onChange} />);
    screen.getByRole('button', { name: /Due/ }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('gridcell', { name: /December 14, 2026/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowDown}');
    expect(screen.getByRole('gridcell', { name: /December 22, 2026/ })).toHaveFocus();
    await user.keyboard('{PageDown}');
    expect(screen.getByRole('gridcell', { name: /January 22, 2027/ })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('gridcell', { name: /January 17, 2027/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('2027-01-17');
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Due/ })).toHaveFocus();
  });

  it('RTL: ArrowRight moves to the previous day and the week starts on Saturday for Arabic', async () => {
    document.documentElement.dir = 'rtl';
    document.documentElement.lang = 'ar';
    const { user } = setup(<DatePicker aria-label="d" value="2026-12-14" />);
    await user.click(screen.getByRole('button'));
    const days = document.querySelectorAll<HTMLElement>('.x-day');
    // 2026-12-01 is a Tuesday; with a Saturday start the first cell of December's grid is 2026-11-28.
    expect(days[0]!.dataset.d).toBe('2026-11-28');
    document.querySelector<HTMLElement>('[data-d="2026-12-14"]')!.focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toHaveAttribute('data-d', '2026-12-13');
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toHaveAttribute('data-d', '2026-12-15');
  });

  it('respects min/max and the Today / Clear actions', async () => {
    const onChange = vi.fn();
    const { user } = setup(
      <DatePicker
        aria-label="d"
        value="2026-12-14"
        min="2026-12-10"
        max="2026-12-20"
        onChange={onChange}
      />,
    );
    await user.click(screen.getByRole('button', { name: /d/ }));
    expect(screen.getByRole('gridcell', { name: /December 9, 2026/ })).toBeDisabled();
    expect(screen.getByRole('gridcell', { name: /December 21, 2026/ })).toBeDisabled();
    await user.click(screen.getByRole('gridcell', { name: /December 9, 2026/ }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('changes month with the arrows and the month/year selects', async () => {
    const { user } = setup(<DatePicker aria-label="d" value="2026-12-14" />);
    await user.click(screen.getByRole('button', { name: /d/ }));
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByRole('grid', { name: /January 2027/ })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Month' }), '5');
    expect(screen.getByRole('grid', { name: /June 2027/ })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Year' }), '2028');
    expect(screen.getByRole('grid', { name: /June 2028/ })).toBeInTheDocument();
  });

  it('is labelled by its Field, posts a hidden value, and Escape does not close a parent dialog', async () => {
    const onClose = vi.fn();
    const { user, container } = setup(
      <Modal open onClose={onClose} title="Edit">
        <Field label="Due date" error="Required">
          <DatePicker name="due" defaultValue="2026-12-14" />
        </Field>
      </Modal>,
    );
    const trigger = screen.getByRole('button', { name: /Due date/ });
    expect(trigger.closest('.x-ctl')).toHaveClass('is-invalid');
    expect(document.querySelector('input[type="hidden"][name="due"]')).toHaveValue('2026-12-14');
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Choose date' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(container).toBeDefined();
  });
});

describe('required form value', () => {
  it('a required DatePicker with a name blocks native form validation until a date is chosen', async () => {
    const { user, container } = setup(
      <form>
        <Field label="Start" required>
          <DatePicker name="start" />
        </Field>
      </form>,
    );
    const form = container.querySelector('form')!;
    expect(form.checkValidity()).toBe(false);
    await user.click(screen.getByRole('button', { name: /Start/ }));
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(form.checkValidity()).toBe(true);
    expect(new FormData(form).get('start')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('TimeField', () => {
  it('parses typed text on blur and Enter', async () => {
    const onChange = vi.fn();
    const { user } = setup(<TimeField aria-label="At" onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'At' });
    await user.type(input, '930pm{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('21:30');
    expect(input).toHaveValue('9:30 PM');
  });

  it('flags unreadable text and does not emit', async () => {
    const onChange = vi.fn();
    const { user } = setup(<TimeField aria-label="At" onChange={onChange} />);
    await user.type(screen.getByRole('combobox'), 'soon{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a time like 09:30');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keyboard: ArrowDown opens the slot list, arrows move, Enter picks, Escape reverts', async () => {
    const onChange = vi.fn();
    const { user } = setup(<TimeField aria-label="At" defaultValue="09:00" onChange={onChange} />);
    const input = screen.getByRole('combobox');
    input.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '9:00 AM' })).toHaveClass('is-active');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('09:30');
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input).toHaveValue('9:30 AM');
  });

  it('picks a slot with the mouse', async () => {
    const onChange = vi.fn();
    const { user } = setup(<TimeField aria-label="At" onChange={onChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: '2:30 PM' }));
    expect(onChange).toHaveBeenCalledWith('14:30');
  });
});

describe('DateTimePicker', () => {
  it('combines date and time into the datetime-local format and fills the missing half', async () => {
    const onChange = vi.fn();
    const { user } = setup(<DateTimePicker aria-label="Starts" onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: /Starts/ }));
    await user.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0]![0]).toMatch(/^\d{4}-\d{2}-\d{2}T09:00$/);
  });

  it('keeps the date when the time changes and posts one hidden value', async () => {
    const onChange = vi.fn();
    const { user } = setup(
      <DateTimePicker
        aria-label="Starts"
        name="startsAt"
        defaultValue="2026-12-14T09:00"
        onChange={onChange}
      />,
    );
    const time = screen.getByRole('combobox', { name: 'Time' });
    await user.clear(time);
    await user.type(time, '4pm{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('2026-12-14T16:00');
    expect(document.querySelector('input[name="startsAt"]')).toHaveValue('2026-12-14T16:00');
  });
});
