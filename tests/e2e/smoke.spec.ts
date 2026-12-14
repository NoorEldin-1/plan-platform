import { expect } from '@playwright/test';
import { test } from './fixtures';

test('home page loads', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.ok()).toBe(true);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
