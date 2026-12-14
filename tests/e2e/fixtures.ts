import { test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * Every spec imports `test` from here (never from `@playwright/test`), so that a hard navigation never hands the
 * spec a half-revealed page.
 *
 * Routes sit under loading boundaries (route skeletons): the document streams the skeleton first and React reveals
 * the finished content afterwards. Until then the finished markup also exists once more inside a hidden
 * `div#S:n`, so a strict locator matches twice. `page.goto`, `reload`, `goBack` and `goForward` therefore resolve
 * only once every boundary is revealed. This applies to every page of every context, including the ones a spec
 * opens itself with `browser.newContext()`. The wait is cheap on pages without boundaries (it is already true).
 * `ready()` (shell/helpers.ts) stays the place that also waits for hydration.
 */
const NAVIGATIONS = ['goto', 'reload', 'goBack', 'goForward'] as const;
const BOUNDARY_TIMEOUT_MS = 15_000;

const patchedPages = new WeakSet<Page>();
const patchedContexts = new WeakSet<BrowserContext>();
// without JavaScript React never reveals a streamed boundary, so there is nothing to wait for
const scriptlessContexts = new WeakSet<BrowserContext>();

async function boundariesRevealed(page: Page): Promise<void> {
  await page.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"]'), undefined, {
    timeout: BOUNDARY_TIMEOUT_MS,
  });
}

export function patchPage(page: Page): Page {
  if (patchedPages.has(page)) return page;
  patchedPages.add(page);
  const target = page as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of NAVIGATIONS) {
    const original = target[name]!.bind(page);
    target[name] = async (...args: unknown[]) => {
      const result = await original(...args);
      const options = args.find((a) => typeof a === 'object' && a !== null) as
        { waitUntil?: string } | undefined;
      // an explicit `commit` asks for the response headers only: leave the page alone
      if (
        options?.waitUntil !== 'commit' &&
        !page.isClosed() &&
        !scriptlessContexts.has(page.context())
      ) {
        await boundariesRevealed(page);
      }
      return result;
    };
  }
  return page;
}

export function patchContext(context: BrowserContext): BrowserContext {
  if (patchedContexts.has(context)) return context;
  patchedContexts.add(context);
  context.pages().forEach(patchPage);
  context.on('page', patchPage);
  return context;
}

function patchBrowser(browser: Browser): Browser {
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async (...args) => {
    const context = await newContext(...args);
    if (args[0]?.javaScriptEnabled === false) scriptlessContexts.add(context);
    return patchContext(context);
  };
  browser.newPage = async (...args) => patchPage(await newPage(...args));
  return browser;
}

// `context` and `page` are covered directly as well: the built-in ones may not go through `browser.newContext`
export const test = base.extend<{ context: BrowserContext; page: Page }, { browser: Browser }>({
  browser: [
    async ({ browser }, use) => {
      await use(patchBrowser(browser));
    },
    { scope: 'worker' },
  ],
  context: async ({ context }, use) => {
    await use(patchContext(context));
  },
  page: async ({ page }, use) => {
    await use(patchPage(page));
  },
});

export { expect } from '@playwright/test';
