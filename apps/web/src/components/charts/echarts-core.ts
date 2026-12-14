/**
 * The Apache ECharts build used by every chart: only the chart types, components and the SVG renderer the product
 * draws are registered (tree shaking keeps the bundle small), and this module is only ever loaded with a dynamic
 * `import()` from `Chart`, so pages without a chart never ship it.
 */
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';

echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, SVGRenderer]);

export { echarts };
