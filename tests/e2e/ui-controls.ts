import { expect, type Locator } from '@playwright/test';

/**
 * Drivers for the design-system Select / DatePicker / DateTimePicker (they replaced the native `<select>` and
 * `<input type=date|datetime-local>`, which Playwright could fill directly).
 */

type Choice = string | { label: string | RegExp };

/** Opens a Select and clicks one option: a string is the option value, `{ label }` its visible text. */
export async function choose(trigger: Locator, choice: Choice): Promise<void> {
  await trigger.click();
  const list = trigger.page().getByRole('listbox');
  await expect(list).toBeVisible();
  const option =
    typeof choice === 'string'
      ? list.locator(`[role="option"][data-value="${choice}"]`)
      : list.getByRole('option', { name: choice.label, exact: typeof choice.label === 'string' });
  await option.click();
  await expect(list).toBeHidden();
}

/** The chosen value of a Select (the trigger carries it as `data-value`). */
export async function expectChosen(trigger: Locator, value: string): Promise<void> {
  await expect(trigger).toHaveAttribute('data-value', value);
}

/** Opens a DatePicker and picks `YYYY-MM-DD` through the year / month selects and the day cell. */
export async function pickDate(trigger: Locator, iso: string): Promise<void> {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  await trigger.click();
  // Locale independent: the calendar panel, its month select (first) and year select (second).
  const dialog = trigger.page().locator('.x-panel[role="dialog"]');
  await expect(dialog).toBeVisible();
  const [month, year] = [
    dialog.locator('select.x-mini').nth(0),
    dialog.locator('select.x-mini').nth(1),
  ];
  await year.selectOption(String(y));
  await month.selectOption(String(m - 1));
  await dialog.locator(`[data-d="${iso}"]`).click();
  await expect(dialog).toBeHidden();
}

/** Fills a DateTimePicker (`YYYY-MM-DDTHH:mm`): the date through the calendar, the time by typing. */
export async function pickDateTime(dateTrigger: Locator, local: string): Promise<void> {
  const [date, time] = local.split('T') as [string, string];
  await pickDate(dateTrigger, date);
  const input = dateTrigger
    .locator('xpath=ancestor::div[contains(@class,"x-dt")][1]')
    .getByRole('combobox');
  await input.fill(time);
  await input.press('Enter');
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
}
