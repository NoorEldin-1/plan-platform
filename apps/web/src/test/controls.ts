import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** Drives the design-system Select / DatePicker / DateTimePicker the way a person would. */

/** Opens a Select and clicks the option with this value (the old `selectOptions(el, value)`). */
export async function pickValue(trigger: HTMLElement, value: string): Promise<void> {
  await userEvent.click(trigger);
  const listbox = await screen.findByRole('listbox');
  const option = listbox.querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`);
  if (!option) throw new Error(`No option with value "${value}"`);
  await userEvent.click(option);
}

/** Opens a Select and clicks the option with this visible label. */
export async function pickLabel(trigger: HTMLElement, label: string | RegExp): Promise<void> {
  await userEvent.click(trigger);
  const listbox = await screen.findByRole('listbox');
  await userEvent.click(within(listbox).getByRole('option', { name: label }));
}

/** Opens a DatePicker and picks `YYYY-MM-DD` through the month and year selects. */
export async function pickDate(trigger: HTMLElement, iso: string): Promise<void> {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  await userEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: /choose date/i });
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Year' }), String(y));
  await userEvent.selectOptions(
    within(dialog).getByRole('combobox', { name: 'Month' }),
    String(m - 1),
  );
  const day = dialog.querySelector<HTMLElement>(`[data-d="${iso}"]`);
  if (!day) throw new Error(`No calendar cell for ${iso}`);
  await userEvent.click(day);
}

/** Fills a DateTimePicker (`YYYY-MM-DDTHH:mm`): the date through the calendar, the time by typing. */
export async function pickDateTime(dateTrigger: HTMLElement, local: string): Promise<void> {
  const [date, time] = local.split('T') as [string, string];
  await pickDate(dateTrigger, date);
  const group = dateTrigger.closest('.x-dt');
  const input = group?.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (!input) throw new Error('DateTimePicker time field not found');
  await userEvent.clear(input);
  await userEvent.type(input, `${time}{Enter}`);
}
