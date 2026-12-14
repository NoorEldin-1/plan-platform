import { describe, expect, it } from 'vitest';
import {
  barOption,
  buildOption,
  donutOption,
  FALLBACK_TOKENS,
  lineOption,
  MAX_SERIES,
  type ChartContext,
} from './options';

const ctx = (over: Partial<ChartContext> = {}): ChartContext => ({
  tokens: FALLBACK_TOKENS,
  rtl: false,
  reducedMotion: false,
  fmt: (n) => `#${n}`,
  ...over,
});

// the option objects are plain data; reading them loosely keeps the assertions short
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const o = (x: unknown) => x as Loose;

describe('lineOption', () => {
  const spec = {
    kind: 'line' as const,
    labels: ['a', 'b', 'c'],
    series: [
      { name: 'This week', values: [1, 2, 3] },
      { name: 'Previous', values: [3, 2, 1] },
    ],
  };

  it('draws the primary series in the brand colour and the comparison dashed in ink', () => {
    const x = o(lineOption(spec, ctx()));
    expect(x.series).toHaveLength(2);
    expect(x.series[0].lineStyle.color).toBe(FALLBACK_TOKENS.series[0]);
    expect(x.series[0].lineStyle.type).toBe('solid');
    expect(x.series[0].areaStyle).toBeDefined();
    expect(x.series[1].lineStyle.color).toBe(FALLBACK_TOKENS.series[1]);
    expect(x.series[1].lineStyle.type).not.toBe('solid');
    expect(x.series[1].areaStyle).toBeUndefined();
  });

  it('never draws more than five series', () => {
    const many = {
      ...spec,
      series: Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, values: [i] })),
    };
    expect(o(lineOption(many, ctx())).series).toHaveLength(MAX_SERIES);
  });

  it('mirrors the axes in right-to-left and formats values with the locale formatter', () => {
    const ltr = o(lineOption(spec, ctx()));
    const rtl = o(lineOption(spec, ctx({ rtl: true })));
    expect(ltr.xAxis.inverse).toBe(false);
    expect(ltr.yAxis.position).toBe('left');
    expect(rtl.xAxis.inverse).toBe(true);
    expect(rtl.yAxis.position).toBe('right');
    expect(ltr.yAxis.axisLabel.formatter(5)).toBe('#5');
    expect(ltr.tooltip.valueFormatter(7)).toBe('#7');
  });

  it('turns animation off for reduced motion', () => {
    expect(o(lineOption(spec, ctx())).animation).toBe(true);
    expect(o(lineOption(spec, ctx({ reducedMotion: true }))).animation).toBe(false);
  });

  it('keeps gaps (null readings) as gaps', () => {
    const x = o(lineOption({ ...spec, series: [{ name: 'a', values: [1, null, 3] }] }, ctx()));
    expect(x.series[0].data).toEqual([1, null, 3]);
  });
});

describe('barOption', () => {
  const spec = {
    kind: 'bar' as const,
    labels: ['s1', 's2'],
    series: [
      { name: 'Completed', values: [3, 4] },
      { name: 'Planned', values: [5, 6] },
    ],
  };

  it('groups series by default and mutes the comparison series', () => {
    const x = o(barOption(spec, ctx()));
    expect(x.series[0].stack).toBeUndefined();
    expect(x.series[0].itemStyle.opacity).toBe(1);
    expect(x.series[1].itemStyle.opacity).toBeLessThan(1);
  });

  it('stacks series for composition over time', () => {
    const x = o(barOption({ ...spec, stacked: true }, ctx()));
    expect(x.series.every((s: Loose) => s.stack === 'total')).toBe(true);
    expect(x.series[1].itemStyle.opacity).toBe(1);
  });
});

describe('donutOption', () => {
  it('drops empty parts, caps the parts at five and shows the centre text', () => {
    const parts = Array.from({ length: 8 }, (_, i) => ({ name: `p${i}`, value: i }));
    const x = o(
      donutOption({ kind: 'donut', parts, center: { value: '28', label: 'posts' } }, ctx()),
    );
    const data = x.series[0].data;
    expect(data).toHaveLength(MAX_SERIES);
    expect(data.every((d: Loose) => d.value > 0)).toBe(true);
    expect(x.graphic.map((g: Loose) => g.style.text)).toEqual(['28', 'posts']);
  });

  it('has no centre text without one', () => {
    const x = o(donutOption({ kind: 'donut', parts: [{ name: 'a', value: 1 }] }, ctx()));
    expect(x.graphic).toEqual([]);
  });
});

describe('buildOption', () => {
  it('dispatches on the kind of chart', () => {
    expect(o(buildOption({ kind: 'donut', parts: [] }, ctx())).series[0].type).toBe('pie');
    expect(
      o(buildOption({ kind: 'bar', labels: [], series: [{ name: 'a', values: [] }] }, ctx()))
        .series[0].type,
    ).toBe('bar');
    expect(
      o(buildOption({ kind: 'line', labels: [], series: [{ name: 'a', values: [] }] }, ctx()))
        .series[0].type,
    ).toBe('line');
  });
});
