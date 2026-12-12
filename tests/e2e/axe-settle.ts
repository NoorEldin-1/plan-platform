import type { Page } from '@playwright/test';

/**
 * Wait until the entrance animations of the page have finished. Axe measures colours mid-flight otherwise: a
 * fading card blends with its background and makes contrast results random. Endless animations (spinners,
 * skeletons) are ignored.
 */
export async function settleAnimations(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
}
