import React from 'react';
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

  it('changes month with the arrows and the month/year Selects', async () => {
    const { user } = setup(<DatePicker aria-label="d" value="2026-12-14" />);
    await user.click(screen.getByRole('button', { name: /d/ }));
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByRole('grid', { name: /January 2027/ })).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Month' }));
    await user.click(screen.getByRole('option', { name: 'June' }));
    expect(screen.getByRole('grid', { name: /June 2027/ })).toBeInTheDocument();
    // Picking in the Select's own popover does not count as an outside press: the calendar stays open.
    expect(screen.getByRole('dialog', { name: 'Choose date' })).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Year' }));
    await user.click(screen.getByRole('option', { name: '2028' }));
    expect(screen.getByRole('grid', { name: /June 2028/ })).toBeInTheDocument();
  });

  it('has no native select inside the panel and limits the years and months to min/max', async () => {
    const { user } = setup(
      <DatePicker aria-label="d" value="2026-12-14" min="2026-10-05" max="2027-02-10" />,
    );
    await user.click(screen.getByRole('button', { name: /d/ }));
    const dialog = screen.getByRole('dialog', { name: 'Choose date' });
    expect(dialog.querySelector('select')).toBeNull();
    await user.click(within(dialog).getByRole('combobox', { name: 'Year' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['2026', '2027']);
    await user.keyboard('{Escape}');
    await user.click(within(dialog).getByRole('combobox', { name: 'Month' }));
    expect(screen.getByRole('option', { name: 'September' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('option', { name: 'October' })).not.toHaveAttribute('aria-disabled');
  });

  describe('keyboard reachability', () => {
    const open = async (props: Partial<React.ComponentProps<typeof DatePicker>> = {}) => {
      const r = setup(<DatePicker aria-label="Due" value="2026-12-14" {...props} />);
      await r.user.click(screen.getByRole('button', { name: /Due/ }));
      return r;
    };

    it('Tab walks Previous, Month, Year, Next, the day grid, Today and Clear without closing', async () => {
      const { user } = await open();
      const dialog = screen.getByRole('dialog', { name: 'Choose date' });
      expect(screen.getByRole('gridcell', { name: /December 14, 2026/ })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Today' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Clear' })).toHaveFocus();
      // The trap wraps to the first control instead of leaving the panel.
      await user.tab();
      expect(screen.getByRole('button', { name: 'Previous month' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('combobox', { name: 'Month' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('combobox', { name: 'Year' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Next month' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('gridcell', { name: /December 14, 2026/ })).toHaveFocus();
      expect(dialog).toBeInTheDocument();
    });

    it('Shift+Tab goes backwards and wraps to the last control', async () => {
      const { user } = await open();
      await user.tab({ shift: true });
      expect(screen.getByRole('button', { name: 'Next month' })).toHaveFocus();
      await user.tab({ shift: true });
      await user.tab({ shift: true });
      await user.tab({ shift: true });
      expect(screen.getByRole('button', { name: 'Previous month' })).toHaveFocus();
      await user.tab({ shift: true });
      expect(screen.getByRole('button', { name: 'Clear' })).toHaveFocus();
    });

    it('Clear and Today are reachable and operable from the keyboard', async () => {
      const onChange = vi.fn();
      const { user } = await open({ onChange });
      await user.tab();
      await user.tab();
      await user.keyboard('{Enter}');
      expect(onChange).toHaveBeenCalledWith('');
      expect(screen.queryByRole('dialog', { name: 'Choose date' })).toBeNull();
      expect(screen.getByRole('button', { name: /Due/ })).toHaveFocus();
    });

    it('the month and year Selects open with the keyboard and keep focus in the panel', async () => {
      const { user } = await open();
      await user.tab({ shift: true });
      await user.tab({ shift: true });
      await user.tab({ shift: true });
      expect(screen.getByRole('combobox', { name: 'Month' })).toHaveFocus();
      await user.keyboard('{ArrowDown}{ArrowUp}{ArrowUp}{Enter}');
      expect(screen.getByRole('grid', { name: /October 2026/ })).toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Choose date' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Month' })).toHaveFocus();
    });

    it('Next month is reachable and moves the month from the keyboard', async () => {
      const { user } = await open();
      await user.tab({ shift: true });
      await user.keyboard('{Enter}');
      expect(screen.getByRole('grid', { name: /January 2027/ })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Next month' })).toHaveFocus();
    });

    it('Tab inside a Modal stays in the calendar instead of jumping to the dialog', async () => {
      const { user } = setup(
        <Modal open onClose={() => {}} title="Edit">
          <Field label="Due date">
            <DatePicker defaultValue="2026-12-14" />
          </Field>
        </Modal>,
      );
      await user.click(screen.getByRole('button', { name: /Due date/ }));
      await user.tab();
      expect(screen.getByRole('button', { name: 'Today' })).toHaveFocus();
    });
  });

  describe('disabled days', () => {
    it('arrow keys never land on a disabled day, they stop at the range edge', async () => {
      const { user } = setup(
        <DatePicker aria-label="d" value="2026-12-12" min="2026-12-10" max="2026-12-20" />,
      );
      await user.click(screen.getByRole('button', { name: /d/ }));
      await user.keyboard('{ArrowLeft}{ArrowLeft}');
      expect(document.activeElement).toHaveAttribute('data-d', '2026-12-10');
      await user.keyboard('{ArrowLeft}');
      expect(document.activeElement).toHaveAttribute('data-d', '2026-12-10');
      await user.keyboard('{ArrowUp}{PageUp}');
      expect(document.activeElement).toHaveAttribute('data-d', '2026-12-10');
      await user.keyboard('{End}');
      expect(document.activeElement).toHaveAttribute('data-d', '2026-12-12');
      await user.keyboard('{PageDown}');
      expect(document.activeElement).toHaveAttribute('data-d', '2026-12-20');
      await user.keyboard('{ArrowRight}{ArrowDown}');
      expect(document.activeElement).toHaveAttribute('data-d', '2026-12-20');
    });

    it('a value outside the range still gives the grid a tab stop on the nearest allowed day', async () => {
      const { user } = setup(
        <DatePicker aria-label="d" value="2026-12-30" min="2026-12-10" max="2026-12-20" />,
      );
      await user.click(screen.getByRole('button', { name: /d/ }));
      const stop = document.querySelector<HTMLElement>('.x-day[tabindex="0"]');
      expect(stop?.dataset.d).toBe('2026-12-20');
      expect(stop).toHaveFocus();
      expect(stop).toBeEnabled();
    });

    it('Previous and Next month stop at the range without losing focus', async () => {
      const { user } = setup(
        <DatePicker aria-label="d" value="2026-12-14" min="2026-12-01" max="2026-12-31" />,
      );
      await user.click(screen.getByRole('button', { name: /d/ }));
      const prev = screen.getByRole('button', { name: 'Previous month' });
      prev.focus();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('grid', { name: /December 2026/ })).toBeInTheDocument();
      expect(prev).toHaveFocus();
      expect(prev).toHaveAttribute('aria-disabled', 'true');
    });
  });

  describe('forms', () => {
    const Form = ({ onSubmit }: { onSubmit: (data: FormData) => void }) => (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(new FormData(e.currentTarget));
        }}
      >
        <DatePicker name="due" aria-label="Due" required />
        <button type="submit">Save</button>
      </form>
    );

    it('required blocks submit while empty and posts the picked value afterwards', async () => {
      const onSubmit = vi.fn();
      const { user } = setup(<Form onSubmit={onSubmit} />);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(onSubmit).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: /Due/ }));
      await user.click(document.querySelector<HTMLElement>('.x-day.today')!);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(String(onSubmit.mock.calls[0]![0].get('due'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('required works without a name too (controlled fields that submit through state)', async () => {
      const onSubmit = vi.fn();
      const Controlled = () => {
        const [v, setV] = React.useState('');
        return (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSubmit(v);
            }}
          >
            <DatePicker aria-label="Due" required value={v} onChange={setV} />
            <button type="submit">Save</button>
          </form>
        );
      };
      const { user } = setup(<Controlled />);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(onSubmit).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: /Due/ }));
      await user.click(document.querySelector<HTMLElement>('.x-day.today')!);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(onSubmit).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    });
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
