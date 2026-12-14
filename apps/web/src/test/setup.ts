import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { fakeInstances } from './echarts-fake';

// every unit test draws charts with the recording stand-in, never with real ECharts
vi.mock('../components/charts/echarts-core', async () => import('./echarts-fake'));

afterEach(() => {
  if (typeof document !== 'undefined') cleanup();
  fakeInstances.length = 0;
});
