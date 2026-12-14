/**
 * Pure ECharts option builders (no DOM, no echarts import): the design rules of the reference live here.
 * Primary series `--brand`, comparison `--ink` (dashed in a line chart), at most five series, axes mirrored in
 * right-to-left locales, no animation when the user prefers reduced motion.
 */
import type { EChartsCoreOption } from 'echarts/core';

/** CSS custom properties of the series, in order: the most important series first. */
export const SERIES_VARS = ['--brand', '--ink', '--teal', '--amber', '--violet'] as const;
export const MAX_SERIES = SERIES_VARS.length;

export interface ChartTokens {
  series: string[];
  ink: string;
  muted: string;
  faint: string;
  line: string;
  surface: string;
  track: string;
  font: string;
}

/** Light-theme values of the tokens, used before the page styles are readable (and in tests). */
export const FALLBACK_TOKENS: ChartTokens = {
  series: ['#2563eb', '#111111', '#0e6f67', '#a44c08', '#6d28d9'],
  ink: '#111111',
  muted: '#66625c',
  faint: '#a8a39d',
  line: '#e2dfdb',
  surface: '#f6f5f3',
  track: '#ebe8e4',
  font: 'system-ui, sans-serif',
};

export interface ChartContext {
  tokens: ChartTokens;
  rtl: boolean;
  reducedMotion: boolean;
  /** Locale number formatting (axis labels, tooltips). */
  fmt: (n: number) => string;
}

export interface LineSpec {
  kind: 'line';
  labels: string[];
  series: { name: string; values: (number | null)[] }[];
}

export interface BarSpec {
  kind: 'bar';
  labels: string[];
  series: { name: string; values: number[] }[];
  /** Stack the series (composition over time) instead of grouping them (comparison). */
  stacked?: boolean;
}

export interface DonutSpec {
  kind: 'donut';
  parts: { name: string; value: number }[];
  center?: { value: string; label: string };
}

export type ChartSpec = LineSpec | BarSpec | DonutSpec;

const text = (c: ChartContext, color: string, size = 11) => ({
  color,
  fontFamily: c.tokens.font,
  fontSize: size,
  fontWeight: 500,
});

const base = (c: ChartContext) => ({
  animation: !c.reducedMotion,
  animationDuration: 400,
  textStyle: { fontFamily: c.tokens.font },
  tooltip: {
    confine: true,
    backgroundColor: c.tokens.surface,
    borderColor: c.tokens.line,
    textStyle: text(c, c.tokens.ink, 12),
    extraCssText: `direction:${c.rtl ? 'rtl' : 'ltr'};`,
  },
});

function cartesian(c: ChartContext, labels: string[]) {
  return {
    grid: { left: 4, right: 8, top: 16, bottom: 4, containLabel: true },
    // mirrored in right-to-left: the first category is on the right and the value axis moves to the right
    xAxis: {
      type: 'category' as const,
      data: labels,
      inverse: c.rtl,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: c.tokens.line } },
      axisLabel: { ...text(c, c.tokens.muted), hideOverlap: true, margin: 10 },
    },
    yAxis: {
      type: 'value' as const,
      position: c.rtl ? ('right' as const) : ('left' as const),
      splitNumber: 4,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { ...text(c, c.tokens.muted), formatter: (v: number) => c.fmt(v) },
      splitLine: { lineStyle: { color: c.tokens.line, type: [3, 4] as number[] } },
    },
  };
}

const seriesColor = (c: ChartContext, i: number): string =>
  c.tokens.series[i] ?? c.tokens.series[c.tokens.series.length - 1] ?? c.tokens.ink;

export function lineOption(spec: LineSpec, c: ChartContext): EChartsCoreOption {
  const series = spec.series.slice(0, MAX_SERIES);
  return {
    ...base(c),
    ...cartesian(c, spec.labels),
    tooltip: {
      ...base(c).tooltip,
      trigger: 'axis',
      valueFormatter: (v: unknown) => fmtValue(c, v),
    },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'line',
      data: s.values,
      smooth: false,
      showSymbol: spec.labels.length <= 2,
      symbolSize: 7,
      lineStyle: {
        width: i === 0 ? 2.25 : 1.5,
        color: seriesColor(c, i),
        // the comparison series is drawn dashed so it never relies on colour alone
        type: i === 0 ? 'solid' : [5, 4],
        opacity: i === 0 ? 1 : 0.7,
      },
      itemStyle: { color: seriesColor(c, i) },
      ...(i === 0 ? { areaStyle: { color: seriesColor(c, i), opacity: 0.12 } } : {}),
    })),
  };
}

export function barOption(spec: BarSpec, c: ChartContext): EChartsCoreOption {
  const series = spec.series.slice(0, MAX_SERIES);
  return {
    ...base(c),
    ...cartesian(c, spec.labels),
    tooltip: {
      ...base(c).tooltip,
      trigger: 'axis',
      valueFormatter: (v: unknown) => fmtValue(c, v),
    },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'bar',
      data: s.values,
      ...(spec.stacked ? { stack: 'total' } : {}),
      barMaxWidth: 38,
      barGap: '12%',
      itemStyle: {
        color: seriesColor(c, i),
        borderRadius: spec.stacked ? 2 : [5, 5, 0, 0],
        // a muted comparison bar keeps the primary series the one that draws the eye
        opacity: !spec.stacked && i > 0 && series.length > 1 ? 0.55 : 1,
      },
    })),
  };
}

export function donutOption(spec: DonutSpec, c: ChartContext): EChartsCoreOption {
  const parts = spec.parts.filter((p) => p.value > 0).slice(0, MAX_SERIES);
  return {
    ...base(c),
    tooltip: {
      ...base(c).tooltip,
      trigger: 'item',
      valueFormatter: (v: unknown) => fmtValue(c, v),
    },
    series: [
      {
        type: 'pie',
        radius: ['66%', '88%'],
        center: ['50%', '50%'],
        startAngle: 90,
        avoidLabelOverlap: true,
        label: { show: false },
        labelLine: { show: false },
        emphasis: { scale: false },
        itemStyle: { borderColor: c.tokens.surface, borderWidth: parts.length > 1 ? 2 : 0 },
        data: parts.map((p, i) => ({
          name: p.name,
          value: p.value,
          itemStyle: { color: seriesColor(c, i) },
        })),
      },
    ],
    graphic: spec.center
      ? [
          {
            type: 'text',
            left: 'center',
            top: '38%',
            style: {
              text: spec.center.value,
              fill: c.tokens.ink,
              font: `600 22px ${c.tokens.font}`,
              textAlign: 'center',
            },
          },
          {
            type: 'text',
            left: 'center',
            top: '54%',
            style: {
              text: spec.center.label,
              fill: c.tokens.muted,
              font: `500 11px ${c.tokens.font}`,
              textAlign: 'center',
            },
          },
        ]
      : [],
  };
}

const fmtValue = (c: ChartContext, v: unknown): string =>
  typeof v === 'number'
    ? c.fmt(v)
    : Array.isArray(v)
      ? v.map((x) => fmtValue(c, x)).join(' - ')
      : String(v ?? '');

export function buildOption(spec: ChartSpec, c: ChartContext): EChartsCoreOption {
  switch (spec.kind) {
    case 'line':
      return lineOption(spec, c);
    case 'bar':
      return barOption(spec, c);
    case 'donut':
      return donutOption(spec, c);
  }
}
