/**
 * Chart type registry: one entry per chart type with its renderer, drop-zone
 * labels, loose aliases, defaults and terminal fallback. Everything that needs
 * to know about chart types (Chart Builder, MCP tools, terminal cards) reads
 * from here, so adding a type is one entry.
 */
import type { ChartCategory, ChartConfig, ChartRenderer, ChartType, ChartTypeInfo, ChartZoneLabels } from '../types/index.js'

const DIMENSION_X = { xAxis: 'X-Axis (dimension)', xAxisPlaceholder: 'Drop a dimension' }
const MEASURE_Y = { yAxis: 'Y-Axis (measure)', yAxisPlaceholder: 'Drop a measure' }
const GROUP_SERIES = { slot: 'seriesField', label: 'Color / Series (optional)', placeholder: 'Group by dimension' } as const

export const CHART_TYPES: ChartTypeInfo[] = [
  {
    type: 'bar',
    defaults: { sortOrder: 'value-desc' },
    label: 'Bar Chart',
    icon: 'M3 3v18h18V3H3zm4 14H5v-6h2v6zm4 0H9V7h2v10zm4 0h-2V9h2v8zm4 0h-2v-4h2v4z',
    description: 'Compare values across categories',
    renderer: 'echarts',
    aliases: ['bars', 'column', 'columns', 'column chart', 'histogram', 'ranking'],
    zones: { ...DIMENSION_X, ...MEASURE_Y, extra: GROUP_SERIES },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a category to X-axis and a number to Y-axis',
    bestFor: ['Comparing categories', 'Ranking', 'Part-to-whole'],
  },
  {
    type: 'stackedBar',
    defaults: { sortOrder: 'value-desc' },
    label: 'Stacked Bar',
    icon: 'M3 3v18h18V3H3zm4 14H5v-3h2v3zm0-4H5v-3h2v3zm4 4H9v-5h2v5zm0-6H9v-4h2v4zm4 6h-2v-3h2v3zm0-4h-2v-5h2v5zm4 4h-2v-2h2v2zm0-3h-2v-2h2v2z',
    description: 'Compare composition across categories',
    renderer: 'echarts',
    aliases: ['stacked', 'stacked column', 'stacked bars', 'composition'],
    zones: { ...DIMENSION_X, ...MEASURE_Y, extra: { slot: 'seriesField', label: 'Series (stacking field)', placeholder: 'Drop a dimension to stack by' } },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a category to X-axis, a number to Y-axis, and a grouping field to Series',
    bestFor: ['Part-to-whole comparison', 'Composition over categories', 'Cumulative totals'],
  },
  {
    type: 'line',
    label: 'Line Chart',
    icon: 'M3.5 18.5l6-6 4 4 8-8M14.5 8.5h6v6',
    description: 'Show trends over time or sequence',
    renderer: 'echarts',
    aliases: ['trend', 'time series', 'timeseries', 'lines', 'sparkline'],
    zones: { ...DIMENSION_X, ...MEASURE_Y, extra: GROUP_SERIES },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Best with time/date on X-axis and numbers on Y-axis',
    bestFor: ['Trends over time', 'Continuous data', 'Multiple series'],
  },
  {
    type: 'area',
    label: 'Area Chart',
    icon: 'M3 17l6-6 4 4 8-8v10H3z',
    description: 'Show magnitude and trends',
    renderer: 'echarts',
    aliases: ['filled line', 'mountain', 'stacked area'],
    zones: { ...DIMENSION_X, ...MEASURE_Y, extra: GROUP_SERIES },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Like line charts but emphasizes volume. Great for stacked comparisons.',
    bestFor: ['Cumulative totals', 'Part-to-whole over time', 'Volume trends'],
  },
  {
    type: 'pie',
    defaults: { sortOrder: 'value-desc' },
    label: 'Pie Chart',
    icon: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8v8l5.66 5.66C14.28 19.04 13.18 20 12 20z',
    description: 'Show proportions of a whole',
    renderer: 'echarts',
    aliases: ['share', 'proportion'],
    zones: { xAxis: 'Slices (dimension)', xAxisPlaceholder: 'Drop a dimension', yAxis: 'Values (measure)', yAxisPlaceholder: 'Drop a measure' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: [],
    guidance: 'Drag a category and a number. Best with 2-6 categories.',
    bestFor: ['Part-to-whole', 'Proportions', 'Simple distributions'],
  },
  {
    type: 'donut',
    defaults: { sortOrder: 'value-desc' },
    label: 'Donut Chart',
    icon: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 14c-2.21 0-4-1.79-4-4s1.79-4 4-4 4 1.79 4 4-1.79 4-4 4z',
    description: 'Proportions with center space for metrics',
    renderer: 'echarts',
    aliases: ['doughnut', 'ring'],
    zones: { xAxis: 'Slices (dimension)', xAxisPlaceholder: 'Drop a dimension', yAxis: 'Values (measure)', yAxisPlaceholder: 'Drop a measure' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: [],
    guidance: 'Like pie but allows showing a total in the center',
    bestFor: ['Part-to-whole', 'Showing total', 'Dashboard KPIs'],
  },
  {
    type: 'scatter',
    label: 'Scatter Plot',
    icon: 'M7 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm5-6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm5 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm-3 4a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    description: 'Show relationships between two variables',
    renderer: 'echarts',
    aliases: ['scatterplot', 'scatter plot', 'xy', 'correlation', 'dot plot', 'points'],
    zones: {
      xAxis: 'X-Axis (measure)',
      xAxisPlaceholder: 'Drop a measure',
      ...MEASURE_Y,
      extra: { slot: 'seriesField', label: 'Color by (optional)', placeholder: 'Group points by dimension' },
    },
    requiredFields: ['measure', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a number to X-axis and another number to Y-axis',
    bestFor: ['Correlation', 'Outlier detection', 'Distribution'],
  },
  {
    type: 'bubble',
    label: 'Bubble Chart',
    icon: 'M7 14a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm5-5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm5 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    description: 'Three-dimensional comparison',
    renderer: 'echarts',
    aliases: ['bubbles'],
    zones: {
      xAxis: 'X-Axis (measure)',
      xAxisPlaceholder: 'Drop a measure',
      ...MEASURE_Y,
      extra: { slot: 'seriesField', label: 'Color by (optional)', placeholder: 'Group points by dimension' },
      size: { slot: 'sizeField', label: 'Size (number)', placeholder: 'Drop a number for bubble size' },
    },
    requiredFields: ['measure', 'measure'],
    optionalFields: ['measure', 'dimension'],
    guidance: 'Like scatter, plus drag a third number to Size for bubble size',
    bestFor: ['Multi-variable comparison', 'Weighted relationships'],
  },
  {
    type: 'heatmap',
    label: 'Heatmap',
    icon: 'M3 3h4v4H3V3zm6 0h4v4H9V3zm6 0h4v4h-4V3zM3 9h4v4H3V9zm6 0h4v4H9V9zm6 0h4v4h-4V9zM3 15h4v4H3v-4zm6 0h4v4H9v-4zm6 0h4v4h-4v-4z',
    description: 'Visualize density or intensity',
    renderer: 'echarts',
    aliases: ['heat map', 'matrix', 'cross tab', 'crosstab', 'grid'],
    zones: {
      ...DIMENSION_X,
      yAxis: 'Y-Axis (dimension)',
      yAxisPlaceholder: 'Drop a dimension',
      extra: { slot: 'colorField', label: 'Value / Intensity', placeholder: 'Drop a measure for color intensity' },
    },
    requiredFields: ['dimension', 'dimension', 'measure'],
    optionalFields: [],
    guidance: 'Drag two categories (X and Y) and a number to Color',
    bestFor: ['Patterns', 'Density', 'Cross-tabulation'],
  },
  {
    type: 'radar',
    label: 'Radar Chart',
    icon: 'M12 2L4 6v6c0 5.55 3.84 10.74 8 12 4.16-1.26 8-6.45 8-12V6l-8-4zm0 3.18l6 3v5.09c0 4.08-2.76 7.91-6 9.14V5.18z',
    description: 'Compare multiple variables',
    renderer: 'echarts',
    aliases: ['spider', 'web', 'star', 'spider web'],
    zones: {
      xAxis: 'Axes (dimension)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Values (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Compare by (optional)', placeholder: 'Group by dimension' },
    },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Best for comparing items across multiple metrics',
    bestFor: ['Multi-metric comparison', 'Performance profiles', 'Balanced scorecards'],
  },
  {
    type: 'choropleth',
    label: 'Map',
    icon: 'M3 6.5L9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20V6.5zm7 .9v8.8l4 1.6V9z',
    description: 'Shade countries, US states or sales regions by value',
    renderer: 'd3',
    aliases: ['map', 'maps', 'geo', 'geomap', 'filled map', 'region map', 'world map', 'us map', 'state map', 'country map'],
    zones: {
      xAxis: 'Region (country, state or region)',
      xAxisPlaceholder: 'Drop a name or ISO / postal code',
      yAxis: 'Value (measure)',
      yAxisPlaceholder: 'Drop a measure',
    },
    defaults: { geography: 'auto', showLegend: true },
    terminalFallback: { as: 'bar', note: 'Map drawn in TinyPivot; this text card ranks the regions instead.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: [],
    guidance: 'Drag a country, US state or region (e.g. EMEA, APAC) and a number',
    bestFor: ['Regional comparison', 'Geographic spread', 'Territory performance'],
  },
  {
    type: 'bullet',
    label: 'Bullet',
    icon: 'M3 5h14v4H3V5zm0 10h10v4H3v-4zm16-11h2v6h-2V4zm-4 10h2v6h-2v-6z',
    description: 'Actual against target with qualitative bands',
    renderer: 'd3',
    aliases: ['bullets', 'target', 'actual vs target', 'vs target', 'kpi', 'progress', 'goal', 'quota'],
    zones: {
      xAxis: 'Rows (dimension)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Actual (measure)',
      yAxisPlaceholder: 'Drop a measure',
      size: { slot: 'targetField', label: 'Target (measure, optional)', placeholder: 'Drop a target measure' },
    },
    defaults: { sortOrder: 'value-desc' },
    terminalFallback: { as: 'bar', note: 'Bullet chart drawn in TinyPivot; this text card shows actuals as bars.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['measure'],
    guidance: 'Drag a category and an actual; add a target measure for the marker',
    bestFor: ['Actual vs target', 'Quota attainment', 'KPI scorecards'],
  },
  {
    type: 'radialBar',
    label: 'Radial Bar',
    icon: 'M12 2a10 10 0 0 1 10 10h-3a7 7 0 0 0-7-7V2zm0 5a5 5 0 0 1 5 5h-3a2 2 0 0 0-2-2V7zM2 12h3a7 7 0 0 0 7 7v3A10 10 0 0 1 2 12z',
    description: 'Bars wrapped around a circle',
    renderer: 'd3',
    aliases: ['radial', 'radial bars', 'circular bar', 'circular bars', 'polar bar', 'gauge', 'rose', 'nightingale', 'wind rose'],
    zones: {
      xAxis: 'Bars (dimension)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Length (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Stack by (optional)', placeholder: 'Group by dimension' },
    },
    defaults: { sortOrder: 'value-desc' },
    terminalFallback: { as: 'bar', note: 'Radial bars drawn in TinyPivot; this text card shows them as straight bars.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a category and a number; add a series to stack',
    bestFor: ['Cyclical categories', 'Ranking at a glance', 'Compact dashboards'],
  },
  {
    type: 'radialArea',
    label: 'Radial Area',
    icon: 'M12 2l3 7 7 1-5 5 2 7-7-4-7 4 2-7-5-5 7-1z',
    description: 'A filled line around a circle, for cycles like months or hours',
    renderer: 'd3',
    aliases: ['polar area', 'radial line', 'circular area', 'radial area chart', 'seasonality', 'clock'],
    zones: {
      xAxis: 'Angle (dimension, e.g. month)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Radius (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Compare by (optional)', placeholder: 'Group by dimension' },
    },
    defaults: { sortOrder: 'label-asc' },
    terminalFallback: { as: 'line', note: 'Radial area drawn in TinyPivot; this text card unrolls it into a line.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Best with an ordered cycle (months, weekdays, hours) and a number',
    bestFor: ['Seasonality', 'Cyclical patterns', 'Year-over-year cycles'],
  },
  {
    type: 'treemap',
    label: 'Treemap',
    icon: 'M3 3h10v10H3V3zm12 0h6v6h-6V3zm0 8h6v10h-6V11zM3 15h10v6H3v-6z',
    description: 'Nested rectangles sized by value',
    renderer: 'd3',
    aliases: ['tree map', 'tiles', 'mosaic', 'hierarchy', 'blocks'],
    zones: {
      xAxis: 'Tiles (dimension)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Size (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Group by (optional parent)', placeholder: 'Drop a parent dimension' },
    },
    defaults: { sortOrder: 'value-desc' },
    terminalFallback: { as: 'bar', note: 'Treemap drawn in TinyPivot; this text card ranks the tiles instead.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a category and a number; add a parent group to nest tiles',
    bestFor: ['Part-to-whole with many items', 'Nested breakdowns', 'Spotting the big few'],
  },
  {
    type: 'sunburst',
    label: 'Sunburst',
    icon: 'M12 2a10 10 0 1 0 10 10h-4a6 6 0 1 1-6-6V2zm0 6a4 4 0 1 0 4 4h-4V8z',
    description: 'Rings of a hierarchy, parent inside, children outside',
    renderer: 'd3',
    aliases: ['sun burst', 'multi-level pie', 'multilevel pie', 'nested donut', 'radial tree'],
    zones: {
      xAxis: 'Outer ring (dimension)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Size (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Inner ring (optional parent)', placeholder: 'Drop a parent dimension' },
    },
    defaults: { sortOrder: 'value-desc' },
    terminalFallback: { as: 'bar', note: 'Sunburst drawn in TinyPivot; this text card ranks the outer ring instead.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a category and a number; add a parent for the inner ring',
    bestFor: ['Two-level part-to-whole', 'Category → subcategory mix'],
  },
  {
    type: 'slope',
    label: 'Slope',
    icon: 'M4 4v16M20 4v16M4 15l16-9M4 8l16 6M4 18l16-2',
    description: 'Who grew and who shrank between two periods',
    renderer: 'd3',
    aliases: ['slopegraph', 'slope graph', 'slope chart', 'before after', 'before and after', 'change', 'period comparison', 'yoy', 'year over year'],
    zones: {
      xAxis: 'Lines (dimension)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Value (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Periods (first vs last, e.g. year)', placeholder: 'Drop a period dimension' },
    },
    defaults: { sortOrder: 'value-desc' },
    terminalFallback: { as: 'bar', note: 'Slope chart drawn in TinyPivot; this text card shows totals as bars.' },
    requiredFields: ['dimension', 'measure', 'dimension'],
    optionalFields: [],
    guidance: 'Drag a category, a number, and a period field (e.g. year) to compare first vs last',
    bestFor: ['Year-over-year change', 'Before and after', 'Rank shifts'],
  },
  {
    type: 'geoSpike',
    label: 'Spike Map',
    icon: 'M3 18h18v2H3v-2zm3-2l2-11 2 11H6zm5 0l2-14 2 14h-4zm5 0l1.5-8 1.5 8h-3z',
    description: 'Vertical columns / spikes rising from countries, US states or regions on a map',
    renderer: 'd3',
    aliases: ['spike map', 'spikemap', 'geo column', 'geo columns', 'map columns', 'columns on map', 'bar map', 'geo bar', '3d map', 'prism map'],
    zones: {
      xAxis: 'Region (country, state or region)',
      xAxisPlaceholder: 'Drop a name or ISO / postal code',
      yAxis: 'Column Height (measure)',
      yAxisPlaceholder: 'Drop a measure',
    },
    defaults: { geography: 'auto', showLegend: true },
    terminalFallback: { as: 'bar', note: 'Spike column map drawn in TinyPivot; this text card ranks the regions instead.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: [],
    guidance: 'Drag a country, US state or region and a numeric measure for spike height',
    bestFor: ['Magnitude on geography', 'Spotting regional hotspots', 'Avoiding small-state distortion'],
  },
  {
    type: 'geoBubble',
    label: 'Bubble Map',
    icon: 'M3 6.5L9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20V6.5zM9 11a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm6.5-2a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z',
    description: 'Proportional bubbles plotted at each country, US state or region centroid',
    renderer: 'd3',
    aliases: ['bubble map', 'bubblemap', 'symbol map', 'proportional symbol', 'dot map', 'geo bubble', 'map bubbles'],
    zones: {
      xAxis: 'Region (country, state or region)',
      xAxisPlaceholder: 'Drop a name or ISO / postal code',
      yAxis: 'Bubble Size (measure)',
      yAxisPlaceholder: 'Drop a measure',
    },
    defaults: { geography: 'auto', showLegend: true },
    terminalFallback: { as: 'bar', note: 'Proportional bubble map drawn in TinyPivot; this text card ranks the regions instead.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: [],
    guidance: 'Drag a country, US state or region and a numeric measure for bubble area',
    bestFor: ['Volume by hub', 'Territory concentration', 'Geographic totals'],
  },
  {
    type: 'waterfall',
    label: 'Waterfall',
    icon: 'M3 13h3v7H3v-7zm4-4h3v4H7V9zm4-4h3v4h-3V5zm4 2h3v5h-3V7zm4 0h3v13h-3V7z',
    description: 'Running bridge of positive and negative drivers from start to total',
    renderer: 'd3',
    aliases: ['bridge', 'bridge chart', 'cascade', 'gtn', 'variance bridge', 'walk', 'revenue bridge', 'mrr bridge'],
    zones: {
      xAxis: 'Steps (dimension)',
      xAxisPlaceholder: 'Drop ordered bridge steps',
      yAxis: 'Delta / Value (measure)',
      yAxisPlaceholder: 'Drop a measure',
    },
    defaults: { sortOrder: 'data' },
    terminalFallback: { as: 'bar', note: 'Waterfall bridge drawn in TinyPivot; this text card shows each step value.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: [],
    guidance: 'Drag ordered steps (e.g. Gross, Rebates, Fees) and signed values',
    bestFor: ['Gross-to-net bridges', 'MRR movement', 'Variance decomposition'],
  },
  {
    type: 'lollipop',
    label: 'Lollipop / Dumbbell',
    icon: 'M4 7h11m0 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 12h7m0 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 17h13m0 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    description: 'Clean stems from 0 to dots (or before/after dumbbells with a target or 2nd series)',
    renderer: 'd3',
    aliases: ['lollipop chart', 'cleveland', 'cleveland dot', 'dumbbell', 'dumbbell chart', 'barbell', 'range plot', 'gap chart'],
    zones: {
      xAxis: 'Categories (dimension)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Value (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Compare 2 groups (dumbbell, optional)', placeholder: 'Optional 2-group dimension' },
      size: { slot: 'targetField', label: 'Benchmark / Target (dumbbell, optional)', placeholder: 'Optional target measure' },
    },
    defaults: { sortOrder: 'value-desc' },
    terminalFallback: { as: 'bar', note: 'Lollipop / dumbbell drawn in TinyPivot; this text card ranks values as bars.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['measure', 'dimension'],
    guidance: 'Drag a category and value; add Target or a 2-value Series for a dumbbell gap plot',
    bestFor: ['Clean rankings', 'Many categories', 'Before vs after gaps'],
  },
  {
    type: 'marimekko',
    label: 'Marimekko',
    icon: 'M3 3h8v10H3V3zm0 11h8v7H3v-7zm9-11h9v6h-9V3zm0 7h9v11h-9V10z',
    description: 'Variable-width stacked mosaic showing market size (width) and share mix (height)',
    renderer: 'd3',
    aliases: ['mekko', 'mosaic plot', 'variable width bar', 'market map', 'marimekko chart'],
    zones: {
      xAxis: 'Columns (width = total)',
      xAxisPlaceholder: 'Drop a dimension',
      yAxis: 'Value (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Stack segments (height = share)', placeholder: 'Drop a segment dimension' },
    },
    defaults: { sortOrder: 'value-desc', showLegend: true },
    terminalFallback: { as: 'bar', note: 'Marimekko mosaic drawn in TinyPivot; this text card ranks column totals.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a column category, a volume measure, and a segment dimension for stacked mix',
    bestFor: ['Market size × share mix', 'Segment composition', 'Portfolio strategy'],
  },
  {
    type: 'sankey',
    label: 'Sankey Flow',
    icon: 'M3 5h3v14H3V5zm15 0h3v14h-3V5zM6 8c6 0 6 4 12 4v3c-6 0-6-4-12-4V8zm0 6c6 0 6 2 12 2v2c-6 0-6-2-12-2v-2z',
    description: 'Proportional flow ribbons across stages, switching paths, or funnels',
    renderer: 'd3',
    aliases: ['alluvial', 'flow', 'flow chart', 'sankey diagram', 'switching', 'funnel flow'],
    zones: {
      xAxis: 'From (source stage)',
      xAxisPlaceholder: 'Drop source column',
      yAxis: 'Flow (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'To (target stage)', placeholder: 'Drop target column' },
    },
    defaults: { showLegend: true },
    terminalFallback: { as: 'bar', note: 'Sankey flow diagram drawn in TinyPivot; this text card ranks top paths.' },
    requiredFields: ['dimension', 'measure', 'dimension'],
    optionalFields: [],
    guidance: 'Drag a source column, a target column, and a flow measure',
    bestFor: ['Patient line-of-therapy switching', 'Revenue & cost flows', 'Funnel & cohort migration'],
  },
  {
    type: 'streamgraph',
    label: '100% Area / Stream',
    icon: 'M3 18c4-6 8-2 12-7s4-4 6-5v12H3zM3 13c4-5 8-3 12-6s4-3 6-3v4c-2 1-4 2-6 5s-8 1-12 7v-7z',
    description: '100% stacked share area or organic streamgraph showing mix shift over time',
    renderer: 'd3',
    aliases: ['stream', 'stream graph', '100% area', 'stacked area', 'percent area', 'share area', 'composition area'],
    zones: {
      xAxis: 'Period (time / dimension)',
      xAxisPlaceholder: 'Drop a date or category',
      yAxis: 'Value (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Segments (stacked mix)', placeholder: 'Drop a segment dimension' },
    },
    defaults: { sortOrder: 'label-asc', stackMode: 'normalize', showLegend: true },
    terminalFallback: { as: 'line', note: '100% stacked area / streamgraph drawn in TinyPivot; this text card shows totals over time.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a time period, a value, and a segment dimension for 100% share composition',
    bestFor: ['Market share evolution (sums to 100%)', 'Originator vs biosimilar mix shift', 'Portfolio composition over time'],
  },
  {
    type: 'boxplot',
    label: 'Box & Beeswarm',
    icon: 'M8 4v3m0 10v3M5 7h6v10H5V7zm0 5h6M16 6v2m0 8v4m-3-12h6v8h-6V8zm0 4h6',
    description: 'Distribution quartiles, median, whiskers, outliers & beeswarm points',
    renderer: 'd3',
    aliases: ['box', 'box plot', 'whisker', 'box and whisker', 'violin', 'beeswarm', 'distribution', 'iqr', 'outliers'],
    zones: {
      xAxis: 'Group (dimension, optional)',
      xAxisPlaceholder: 'Drop a group dimension',
      yAxis: 'Observation (numeric)',
      yAxisPlaceholder: 'Drop a numeric column',
    },
    defaults: { sortOrder: 'value-desc', startAtZero: true },
    terminalFallback: { as: 'bar', note: 'Box & beeswarm distribution drawn in TinyPivot; this text card summarizes group medians.' },
    requiredFields: ['measure'],
    optionalFields: ['dimension'],
    guidance: 'Drag a numeric column to inspect spread, quartiles, and outliers; add a category to compare groups',
    bestFor: ['Price & rebate dispersion', 'Time-to-fill distributions', 'Spotting cohort outliers'],
  },
  {
    type: 'bump',
    label: 'Bump (Rank)',
    icon: 'M4 6h4l8 12h4M4 18h4l8-12h4M4 12h16',
    description: 'Track how brand, payer, or rep rankings change over time',
    renderer: 'd3',
    aliases: ['bump chart', 'rank', 'ranking', 'rank over time', 'leaderboard trend'],
    zones: {
      xAxis: 'Period (dimension)',
      xAxisPlaceholder: 'Drop a period column',
      yAxis: 'Metric to rank by (measure)',
      yAxisPlaceholder: 'Drop a measure',
      extra: { slot: 'seriesField', label: 'Entities to rank', placeholder: 'Drop a brand or payer' },
    },
    defaults: { sortOrder: 'label-asc', showLegend: true },
    terminalFallback: { as: 'line', note: 'Bump rank chart drawn in TinyPivot; this text card shows metric trends.' },
    requiredFields: ['dimension', 'measure', 'dimension'],
    optionalFields: [],
    guidance: 'Drag a period, a metric, and a series column to watch rankings cross over time',
    bestFor: ['Market share leaderboard shifts', 'Payer rank changes', 'Product adoption races'],
  },
  {
    type: 'calendar',
    label: 'Calendar Heatmap',
    icon: 'M4 5h16v15H4V5zm0 4h16M8 3v4m8-4v4M8 13h2v2H8v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2z',
    description: 'Daily calendar grid highlighting seasonality, spikes, and missing feed days',
    renderer: 'd3',
    aliases: ['calendar heatmap', 'calendar grid', 'daily heatmap', 'contribution graph', 'activity grid'],
    zones: {
      xAxis: 'Date (temporal)',
      xAxisPlaceholder: 'Drop a date column',
      yAxis: 'Daily intensity (measure)',
      yAxisPlaceholder: 'Drop a measure',
    },
    defaults: { sortOrder: 'label-asc', showLegend: true },
    terminalFallback: { as: 'line', note: 'Calendar heatmap drawn in TinyPivot; this text card summarizes daily values.' },
    requiredFields: ['temporal', 'measure'],
    optionalFields: [],
    guidance: 'Drag a date column and a numeric measure to inspect daily patterns and data gaps',
    bestFor: ['Daily claims & feed gap detection', 'Seasonality & weekday patterns', 'Operational uptime'],
  },
  {
    type: 'network',
    label: 'Network Graph',
    icon: 'M6 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm12 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm-6 10a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8.2 9.5l3.1 6.8m4.5-6.8l-3.1 6.8M8.5 8.5h7',
    description: 'Force-directed relationship network sized by weighted degree',
    renderer: 'd3',
    aliases: ['graph', 'force', 'force graph', 'force directed', 'chord', 'relationship graph', 'co-occurrence'],
    zones: {
      xAxis: 'Source node (dimension)',
      xAxisPlaceholder: 'Drop source node',
      yAxis: 'Link weight (optional measure)',
      yAxisPlaceholder: 'Drop a weight measure',
      extra: { slot: 'seriesField', label: 'Target node', placeholder: 'Drop target node' },
    },
    defaults: { showLegend: true },
    terminalFallback: { as: 'bar', note: 'Force-directed network graph drawn in TinyPivot; this text card ranks top links.' },
    requiredFields: ['dimension', 'dimension'],
    optionalFields: ['measure'],
    guidance: 'Drag source and target node columns plus an optional link weight',
    bestFor: ['Co-prescribing networks', 'Prescriber–payer links', 'Entity & cluster relationships'],
  },
  {
    type: 'candlestick',
    label: 'Candlestick (OHLC)',
    icon: 'M6 4v2H4v10h2v4h2v-4h2V6H8V4H6zm10 2v3h-2v8h2v3h2v-3h2V9h-2V6h-2z',
    description: 'Stock / OHLC price action with optional volume bars and moving averages',
    renderer: 'd3',
    aliases: ['ohlc', 'candle', 'candles', 'stock', 'stocks', 'kline', 'price action', 'equity'],
    zones: {
      xAxis: 'Date / Trading Period',
      xAxisPlaceholder: 'Drop date column',
      yAxis: 'Close Price (OHLC auto-detected)',
      yAxisPlaceholder: 'Drop close price',
      size: { slot: 'sizeField', label: 'Volume (optional)', placeholder: 'Drop volume column' },
    },
    defaults: { sortOrder: 'data', showLegend: true, startAtZero: false, showVolume: true },
    terminalFallback: { as: 'line', note: 'OHLC candlestick chart drawn in TinyPivot; this text card plots closing price.' },
    requiredFields: ['temporal', 'measure'],
    optionalFields: ['measure'],
    guidance: 'Include date, open, high, low, and close columns (plus optional volume); OHLC columns auto-detect by name',
    bestFor: ['Stock & crypto price action', 'OHLC + volume analysis', 'Earnings & breakout research'],
  },
  {
    type: 'custom',
    label: 'Custom & infographic',
    icon: 'M4 17l5-5 4 3 7-8M4 20h16M7 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    description: 'A tailored infographic, layered D3 grammar (dual-axis, histograms, density, facets, maps) or sandboxed HTML and D3',
    renderer: 'd3',
    aliases: ['custom d3', 'layered', 'combo', 'combo chart', 'dual axis', 'bar line', 'histogram', 'density', 'ridgeline', 'ribbon', 'fan chart', 'gantt', 'strip', 'error bar', 'custom chart', 'infographic', 'story'],
    zones: {
      ...DIMENSION_X,
      ...MEASURE_Y,
      extra: GROUP_SERIES,
      size: { slot: 'sizeField', label: 'Size (optional)', placeholder: 'Drop a measure' },
    },
    defaults: { startAtZero: true },
    terminalFallback: { as: 'bar', note: 'Custom layered D3 visual drawn in TinyPivot; this text card summarizes values.' },
    requiredFields: ['dimension', 'measure'],
    optionalFields: ['dimension', 'measure'],
    guidance: 'Ask your agent for an infographic, or compose D3 layers via options.customSpec',
    bestFor: ['Dual-axis volume + share combos', 'Histograms & density ridges', 'Confidence ribbons', 'Sandboxed bespoke D3'],
  },
]

export const CHART_CATEGORY_ORDER: readonly ChartCategory[] = [
  'compare',
  'trend',
  'financial',
  'composition',
  'distribution',
  'flow',
  'geo',
]

export const CHART_CATEGORY_LABELS: Record<ChartCategory, string> = {
  compare: 'Comparison & Ranking',
  trend: 'Trend & Time',
  financial: 'Financial & Stock',
  composition: 'Part-to-Whole',
  distribution: 'Distribution & Correlation',
  flow: 'Flow & Relationships',
  geo: 'Maps & Custom',
}

export const CHART_TYPE_CATEGORIES: Record<ChartType, ChartCategory> = {
  bar: 'compare',
  stackedBar: 'compare',
  lollipop: 'compare',
  bullet: 'compare',
  radialBar: 'compare',
  radar: 'compare',
  line: 'trend',
  area: 'trend',
  slope: 'trend',
  bump: 'trend',
  streamgraph: 'trend',
  calendar: 'trend',
  radialArea: 'trend',
  candlestick: 'financial',
  waterfall: 'financial',
  pie: 'composition',
  donut: 'composition',
  treemap: 'composition',
  sunburst: 'composition',
  marimekko: 'composition',
  scatter: 'distribution',
  bubble: 'distribution',
  heatmap: 'distribution',
  boxplot: 'distribution',
  sankey: 'flow',
  network: 'flow',
  choropleth: 'geo',
  geoBubble: 'geo',
  geoSpike: 'geo',
  custom: 'geo',
}

export interface ChartTypeGroup {
  category: ChartCategory
  label: string
  items: ChartTypeInfo[]
}

/** Group chart types by category for compact categorized dropdown menus. */
export function groupChartTypesByCategory(query = ''): ChartTypeGroup[] {
  const q = query.trim().toLowerCase()
  const byCategory = new Map<ChartCategory, ChartTypeInfo[]>()
  for (const cat of CHART_CATEGORY_ORDER)
    byCategory.set(cat, [])

  for (const ct of CHART_TYPES) {
    if (q) {
      const hay = `${ct.label} ${ct.type} ${ct.description} ${ct.aliases.join(' ')}`.toLowerCase()
      if (!hay.includes(q))
        continue
    }
    const cat = ct.category ?? CHART_TYPE_CATEGORIES[ct.type] ?? 'compare'
    byCategory.get(cat)?.push({ ...ct, category: cat })
  }

  return CHART_CATEGORY_ORDER
    .map(category => ({
      category,
      label: CHART_CATEGORY_LABELS[category],
      items: byCategory.get(category) ?? [],
    }))
    .filter(group => group.items.length > 0)
}

const TYPE_BY_ID = new Map<ChartType, ChartTypeInfo>(CHART_TYPES.map(t => [t.type, t]))

/** Lowercase and drop spaces, dashes and underscores so 'Radial-Bar' and 'radial bar' match. */
function normalizeTypeName(name: string): string {
  return name.toLowerCase().replace(/[\s_\-]+/g, '')
}

const TYPE_BY_NAME = new Map<string, ChartType>()
for (const info of CHART_TYPES) {
  for (const name of [info.type, info.label, ...info.aliases])
    TYPE_BY_NAME.set(normalizeTypeName(name), info.type)
}

/** Every chart type id, in menu order. */
export const CHART_TYPE_IDS = CHART_TYPES.map(t => t.type)

/**
 * Resolve a loose chart name ('map', 'Radial Bar', 'gauge', 'stacked column')
 * to a chart type, or `null` when nothing matches.
 */
export function resolveChartType(name: string | null | undefined): ChartType | null {
  if (!name)
    return null
  return TYPE_BY_NAME.get(normalizeTypeName(name)) ?? null
}

/** Get chart type info by type */
export function getChartTypeInfo(type: ChartType): ChartTypeInfo | undefined {
  return TYPE_BY_ID.get(type)
}

export function getChartRenderer(type: ChartType): ChartRenderer {
  return TYPE_BY_ID.get(type)?.renderer ?? 'echarts'
}

export function isD3ChartType(type: ChartType): boolean {
  return getChartRenderer(type) === 'd3'
}

/** True when a chart config renders through the D3 engine (native D3 type or small-multiples `facetField`). */
export function isD3ChartConfig(config: ChartConfig): boolean {
  return isD3ChartType(config.type) || Boolean(config.facetField)
}

/** The module that draws a config: `@smallwebco/tinypivot-core/<engine>`. */
export function chartEngine(config: ChartConfig): 'd3' | 'echarts' | 'infographic' {
  const { story, blocks, html, code } = (config.type === 'custom' && config.options?.customSpec) || {}
  if (story || blocks?.length || html || code?.trim())
    return 'infographic'
  return isD3ChartConfig(config) ? 'd3' : 'echarts'
}

export function getChartZoneLabels(type: ChartType): ChartZoneLabels {
  return (TYPE_BY_ID.get(type) ?? CHART_TYPES[0]).zones
}

/**
 * Options with the chart type's defaults filled in under anything the user set.
 * Defaults are applied at read time, so switching types never leaves one type's
 * defaults behind on another.
 */
export function getEffectiveChartOptions(config: ChartConfig): NonNullable<ChartConfig['options']> {
  const defaults = TYPE_BY_ID.get(config.type)?.defaults ?? {}
  const options: Record<string, unknown> = { ...defaults }
  for (const [key, value] of Object.entries(config.options ?? {})) {
    if (value !== undefined)
      options[key] = value
  }
  return options as NonNullable<ChartConfig['options']>
}
