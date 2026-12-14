// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en.json';
import ar from '../../../messages/ar.json';
import { fakeInstances } from '../../test/echarts-fake';
import { Chart } from './chart';

const spec = {
  kind: 'bar' as const,
  labels: ['a', 'b'],
  series: [
    { name: 'One', values: [1, 2] },
    { name: 'Two', values: [3, 4] },
  ],
};
const table = {
  head: ['Name', 'One', 'Two'],
  rows: [
    ['a', '1', '3'],
    ['b', '2', '4'],
  ],
};

const ui = (locale: 'en' | 'ar' = 'en', props: Partial<Parameters<typeof Chart>[0]> = {}) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
    <Chart spec={spec} label="Two series over two sprints" table={table} testId="c" {...props} />
  </NextIntlClientProvider>
);

describe('Chart', () => {
  it('draws with ECharts into a labelled image and keeps the same numbers in a table', async () => {
    render(ui());
    expect(screen.getByRole('img', { name: 'Two series over two sprints' })).toBeInTheDocument();
    await waitFor(() => expect(fakeInstances).toHaveLength(1));
    const option = fakeInstances[0]!.options[0] as { series: { name: string; type: string }[] };
    expect(option.series.map((s) => s.name)).toEqual(['One', 'Two']);
    expect(option.series[0]!.type).toBe('bar');
    // the disclosure is closed by default but always in the document
    expect(screen.getByText('View data as table')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Two' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'b' })).toBeInTheDocument();
  });

  it('lists the series in a legend only when there are several', () => {
    const { unmount } = render(ui());
    expect(screen.getByRole('list', { name: 'Chart legend' })).toBeInTheDocument();
    unmount();
    render(ui('en', { spec: { ...spec, series: [spec.series[0]!] } }));
    expect(screen.queryByRole('list', { name: 'Chart legend' })).toBeNull();
  });

  it('mirrors the axes in Arabic and speaks Arabic', async () => {
    render(ui('ar'));
    await waitFor(() => expect(fakeInstances).toHaveLength(1));
    const option = fakeInstances[0]!.options[0] as { xAxis: { inverse: boolean } };
    expect(option.xAxis.inverse).toBe(true);
    expect(screen.getByText('عرض البيانات كجدول')).toBeInTheDocument();
  });

  it('disposes the chart when it unmounts', async () => {
    const { unmount } = render(ui());
    await waitFor(() => expect(fakeInstances).toHaveLength(1));
    unmount();
    expect(fakeInstances[0]!.disposed).toBe(true);
  });

  it('does not draw twice for an equal spec built again on every render', async () => {
    const { rerender } = render(ui());
    await waitFor(() => expect(fakeInstances).toHaveLength(1));
    rerender(ui());
    rerender(ui());
    expect(fakeInstances).toHaveLength(1);
  });
});
