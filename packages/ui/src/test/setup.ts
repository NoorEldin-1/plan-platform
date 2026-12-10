import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('dir');
});

// jsdom lacks these; components feature-detect, but tests that call them need no-ops.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

// Tests run with reduced motion so overlays unmount synchronously; motion.test.tsx overrides this.
export function mockMatchMedia(reduced: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduced : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}
mockMatchMedia(true);
