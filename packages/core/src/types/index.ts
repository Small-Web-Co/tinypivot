import type { ExtendedThemeId } from '../theme/extended-themes.js'

/**
 * TinyPivot Core - Type Definitions
 * Framework-agnostic types used across Vue and React packages
 */

// Grid Types
export interface NumericRange {
  min: number | null
  max: number | null
}

export type NumberFormat = 'us' | 'eu' | 'plain'
export type DateFormat = 'us' | 'eu' | 'iso'

/**
 * Theme options for DataGrid and related components.
 *
 * - `'light'` / `'dark'` / `'auto'`: the original light/dark modes (auto resolves to
 *   `'light'` or `'dark'` based on system preference).
 * - Brand themes: each brand has a light variant (e.g. `'slate'`) and a dark
 *   variant (e.g. `'slate-dark'`). The class `vpg-theme-${theme}` is applied
 *   on the root and themed via CSS.
 * - Unified themes (`'paper'`, `'greenbar'`, `'onebit'`, `'crt-amber'`,
 *   `'crt-green'`): style the grid and bring a matching chart preset and
 *   rendering look. The two CRT themes are dark.
 */
export type Theme
  = | 'light'
    | 'dark'
    | 'auto'
    | 'slate' | 'slate-dark'
    | 'zinc' | 'zinc-dark'
    | 'indigo' | 'indigo-dark'
    | 'violet' | 'violet-dark'
    | 'emerald' | 'emerald-dark'
    | 'sky' | 'sky-dark'
    | 'rose' | 'rose-dark'
    | 'amber' | 'amber-dark'
    | 'solar' | 'solar-dark'
    | 'mono' | 'mono-dark'
    | 'daylight' | 'sand' | 'graphite'
    | 'paper' | 'greenbar' | 'onebit' | 'crt-amber' | 'crt-green'

/**
 * Resolved theme value passed to child components (no `'auto'`).
 * Equivalent to `Theme` minus `'auto'`.
 */
export type ResolvedTheme = Exclude<Theme, 'auto'>

export interface DateRange {
  min: string | null // ISO date string
  max: string | null // ISO date string
}

export interface ColumnStats {
  uniqueValues: string[]
  totalCount: number
  nullCount: number
  type: 'string' | 'number' | 'date' | 'boolean' | 'mixed'
  /** Min value for numeric columns */
  numericMin?: number
  /** Max value for numeric columns */
  numericMax?: number
  /** Min date for date columns (ISO string) */
  dateMin?: string
  /** Max date for date columns (ISO string) */
  dateMax?: string
}

/** Filter value can be either selected values, numeric range, or date range */
export type ColumnFilterValue = string[] | NumericRange | DateRange

export interface GridOptions<T = Record<string, unknown>> {
  data: T[]
  columns?: string[]
  enableSorting?: boolean
  enableFiltering?: boolean
  pageSize?: number
}

// Pivot Table Types
export type AggregationFunction = 'sum' | 'count' | 'avg' | 'min' | 'max' | 'countDistinct' | 'median' | 'stdDev' | 'percentOfTotal' | 'custom'

export interface PivotField {
  field: string
  label?: string
}

/**
 * Custom aggregation function signature
 * @param values - Array of numeric values to aggregate
 * @param allFieldValues - Optional: all values across fields for cross-field calculations
 * @returns Aggregated value or null
 */
export type CustomAggregationFn = (
  values: number[],
  allFieldValues?: Record<string, number[]>,
) => number | null

export interface PivotValueField extends PivotField {
  aggregation: AggregationFunction
  /** Custom aggregation function (required when aggregation is 'custom') */
  customFn?: CustomAggregationFn
  /** Custom label for the aggregation (used with 'custom' aggregation) */
  customLabel?: string
  /** Custom symbol for the aggregation (used with 'custom' aggregation) */
  customSymbol?: string
}

/**
 * Calculated field that computes values from other aggregated fields
 * Supports formulas like "SUM(Revenue) / SUM(Units)"
 */
export interface CalculatedField {
  /** Unique identifier for the calculated field */
  id: string
  /** Display name for the calculated field */
  name: string
  /** Formula expression (e.g., "SUM(revenue) / SUM(units) * 100") */
  formula: string
  /** How to format the result */
  formatAs?: 'number' | 'percent' | 'currency'
  /** Number of decimal places */
  decimals?: number
}

export interface PivotConfig {
  rowFields: string[]
  columnFields: string[]
  valueFields: PivotValueField[]
  showRowTotals: boolean
  showColumnTotals: boolean
  /** Calculated fields that derive values from other aggregations */
  calculatedFields?: CalculatedField[]
  /**
   * Per-field value filters for axis (row/column) fields.
   * Maps a field name to the list of EXCLUDED values, stringified the same
   * way pivot keys are built: `String(value ?? '(blank)')`.
   * Rows whose value is excluded are removed before aggregation, so cells,
   * totals, and grand totals all reflect the filter.
   * An absent or empty entry means the field is not filtered.
   */
  fieldFilters?: Record<string, string[]>
}

export interface PivotCell {
  value: number | null
  count: number
  formattedValue: string
}

/** Describes one row-group boundary that begins at a given visible row */
export interface PivotGroupStart {
  /** Depth of the group in the row hierarchy (0 = outermost) */
  depth: number
  /** Path values up to this group level (e.g. ['West'] at depth 0) */
  path: string[]
  /** NUL-joined path key for use in collapsedPaths sets */
  key: string
  /** True when this group is currently collapsed */
  isCollapsed: boolean
}

export interface PivotRowMeta {
  /** Full path for this row (leaf: all rowField values; subtotal: partial path) */
  path: string[]
  /** NUL-joined key for this row's path */
  key: string
  /**
   * True when this row is a collapsed-group subtotal row.
   * False for normal leaf rows.
   */
  isSubtotal: boolean
  /**
   * Groups that begin at this row (i.e. this is the first visible row for each group).
   * The UI places chevrons in the group header cells at these depths.
   * Only depths < rowFields.length - 1 are collapsible.
   */
  groupStarts: PivotGroupStart[]
}

export interface PivotResult {
  headers: string[][]
  rowHeaders: string[][]
  data: PivotCell[][]
  rowTotals: PivotCell[]
  columnTotals: PivotCell[]
  grandTotal: PivotCell
  /** Metadata for each row, parallel to rowHeaders */
  rowMeta: PivotRowMeta[]
}

export interface FieldStats {
  field: string
  type: 'string' | 'number' | 'date' | 'boolean' | 'mixed'
  uniqueCount: number
  isNumeric: boolean
}

// Pivot Layout Types
/**
 * Controls how repeated parent row-header values are displayed in a pivot table.
 * - `'grouped'`: merge consecutive identical parent values into a single spanning cell (rowspan).
 * - `'tabular'`: repeat the value on every row (classic behaviour).
 */
export type PivotLayout = 'grouped' | 'tabular'

// Component Props Types
export type DataGridViewMode = 'ai' | 'grid' | 'pivot' | 'chart'

export interface DataGridProps {
  data: Record<string, unknown>[]
  loading?: boolean
  rowHeight?: number
  headerHeight?: number
  fontSize?: 'xs' | 'sm' | 'base'
  licenseKey?: string
  // Feature toggles
  showPivot?: boolean
  enableExport?: boolean
  enableSearch?: boolean
  enablePagination?: boolean
  pageSize?: number
  enableRowSelection?: boolean
  enableColumnResize?: boolean
  enableClipboard?: boolean
  theme?: Theme
  /** Number display format: 'us' (1,234.56), 'eu' (1.234,56), 'plain' (1234.56) */
  numberFormat?: NumberFormat
  /** Date display format: 'us' (MM/DD/YYYY), 'eu' (DD/MM/YYYY), 'iso' (YYYY-MM-DD) */
  dateFormat?: DateFormat
  /** Override auto-detected chart field roles (dimension/measure/temporal) per column name */
  fieldRoleOverrides?: FieldRoleOverrides
  stripedRows?: boolean
  exportFilename?: string
  // Vertical resize
  enableVerticalResize?: boolean
  initialHeight?: number
  minHeight?: number
  maxHeight?: number
  /**
   * Controls how repeated parent row-header values are displayed in pivot mode.
   * - `'grouped'` (default): merge consecutive identical parent values into a single spanning cell.
   * - `'tabular'`: repeat the value on every row (classic behaviour).
   */
  pivotLayout?: PivotLayout
  /** Optional controlled/initial active view mode ('grid' | 'pivot' | 'chart' | 'ai') */
  viewMode?: DataGridViewMode
  /** Optional initial or programmatically updated pivot configuration */
  pivotConfig?: Partial<PivotConfig>
  /** Optional initial or programmatically updated chart configuration */
  chartConfig?: Partial<ChartConfig>
  /** Optional chart preset. Defaults to the grid theme's matching preset for unified themes, else `'code'`. */
  chartTheme?: ChartThemePreset
  /** Dashboard filters: a control per field above every view, narrowing the grid, pivot and chart together */
  filterFields?: string[]
}

export interface PivotTableProps {
  result: PivotResult
  rowFields: string[]
  columnFields: string[]
  valueFields: PivotValueField[]
  showRowTotals: boolean
  showColumnTotals: boolean
  fontSize?: 'xs' | 'sm' | 'base'
}

// License Types
export type LicenseType = 'free' | 'pro-single' | 'pro-unlimited' | 'pro-team' | 'mcp-pro' | 'mcp-team'

export interface LicenseFeatures {
  pivot: boolean
  advancedAggregations: boolean
  percentageMode: boolean
  sessionPersistence: boolean
  noWatermark: boolean
  /** Chart builder feature (Pro only) */
  charts: boolean
  /** AI Data Analyst feature (Pro only) */
  aiAnalyst: boolean
  /** Drill-through to underlying source rows (Pro only) */
  drillThrough: boolean
  /** XLSX export with styling (Pro only) */
  xlsxExport: boolean
}

export interface LicenseInfo {
  type: LicenseType
  isValid: boolean
  expiresAt?: Date
  features: LicenseFeatures
}

// Event Types
export interface FilterEvent {
  columnId: string
  values: string[]
}

export interface SortEvent {
  columnId: string
  direction: 'asc' | 'desc' | null
}

export interface CellClickEvent {
  rowIndex: number
  colIndex: number
  value: unknown
  rowData: Record<string, unknown>
}

export interface SelectionChangeEvent {
  cells: Array<{ row: number, col: number }>
  values: unknown[]
}

export interface RowSelectionChangeEvent {
  selectedIndices: number[]
  selectedRows: Record<string, unknown>[]
}

export interface ExportEvent {
  rowCount: number
  filename: string
}

export interface CopyEvent {
  text: string
  cellCount: number
}

// Feature options types
export interface PaginationOptions {
  pageSize?: number
  currentPage?: number
}

export interface ExportOptions {
  filename?: string
  includeHeaders?: boolean
  delimiter?: string
  /** Number format for exported values */
  numberFormat?: NumberFormat
  /** Date format for exported values */
  dateFormat?: DateFormat
}

export interface XlsxExportOptions extends ExportOptions {
  /** Worksheet name (default: 'Sheet1') */
  sheetName?: string
  /** Custom number formats per column key (e.g. { revenue: '#,##0.00' }) */
  numberFormats?: Record<string, string>
}

export interface SelectionBounds {
  minRow: number
  maxRow: number
  minCol: number
  maxCol: number
}

// Filter state
export interface ColumnFilter {
  id: string
  value: ColumnFilterValue
}

export interface ActiveFilter {
  column: string
  values: string[]
  /** Numeric range filter (only for numeric columns) */
  numericRange?: NumericRange
}

/** Type guard to check if filter value is a numeric range */
export function isNumericRange(value: ColumnFilterValue): value is NumericRange {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  if (!('min' in value) && !('max' in value))
    return false
  const v = value as unknown as Record<string, unknown>
  return (v.min === null || typeof v.min === 'number') && (v.max === null || typeof v.max === 'number')
}

/** Type guard to check if filter value is a date range */
export function isDateRange(value: ColumnFilterValue): value is DateRange {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  if (!('min' in value) && !('max' in value))
    return false
  const v = value as unknown as Record<string, unknown>
  return (v.min === null || typeof v.min === 'string') && (v.max === null || typeof v.max === 'string')
}

// Chart Types
export type ChartType
  = | 'bar'
    | 'stackedBar'
    | 'line'
    | 'area'
    | 'pie'
    | 'donut'
    | 'scatter'
    | 'bubble'
    | 'heatmap'
    | 'radar'
    // D3-rendered (lazy-loaded from `@smallwebco/tinypivot-core/d3`)
    | 'choropleth'
    | 'geoSpike'
    | 'geoBubble'
    | 'waterfall'
    | 'lollipop'
    | 'marimekko'
    | 'sankey'
    | 'streamgraph'
    | 'boxplot'
    | 'bump'
    | 'calendar'
    | 'network'
    | 'bullet'
    | 'radialBar'
    | 'radialArea'
    | 'treemap'
    | 'sunburst'
    | 'slope'
    | 'candlestick'
    | 'custom'

/** High-level grouping for chart type dropdown pickers. */
export type ChartCategory = 'compare' | 'trend' | 'financial' | 'composition' | 'distribution' | 'flow' | 'geo'

/** Series normalization / financial return transform for line and area charts. */
export type ChartValueTransform = 'none' | 'indexed100' | 'pctChange' | 'drawdown'

/** One declarative mark layer inside a `custom` D3 Grammar-of-Graphics chart. */
export type CustomD3Mark = 'bar' | 'line' | 'area' | 'point' | 'rule' | 'rect' | 'tick' | 'text' | 'spike'

/** Built-in statistical transform for a `custom` D3 layer. */
export type CustomD3Transform = 'bin' | 'density' | 'movingAvg' | 'cumulative'

export interface CustomD3Layer {
  mark: CustomD3Mark
  x?: string
  x2?: string
  y?: string
  y2?: string
  color?: string
  size?: string
  label?: string
  /** Bind this layer to the primary `'left'` Y-axis (default) or a secondary `'right'` Y-axis (dual-axis combos). */
  yAxis?: 'left' | 'right'
  /** Stack bars or areas by `color` (`'zero'` for counts/totals, `'normalize'` for 100% shares). */
  stack?: 'zero' | 'normalize'
  /** Built-in statistical transform applied before drawing (`bin` histogram, `density` KDE, `movingAvg` rolling mean, `cumulative` running sum). */
  transform?: CustomD3Transform
  /** Bin count for `transform: 'bin'` (default: auto Sturges/12). */
  bins?: number
  /** Rolling window size for `transform: 'movingAvg'` (default: 3). */
  window?: number
  /** Constant Y reference value (for `rule` or horizontal benchmark lines / band start). */
  yValue?: number
  /** Optional upper Y value for shaded reference bands (`mark: 'rect'`). */
  yValue2?: number
  /** Constant X reference value (for vertical `rule` lines / band start). */
  xValue?: string | number
  /** Optional end X value for vertical shaded reference bands (`mark: 'rect'`). */
  xValue2?: string | number
  /** Draw directional arrowheads along `line` trajectories (connected scatterplots). */
  arrow?: boolean
  opacity?: number
  dashed?: boolean
  strokeWidth?: number
}

/** A chart inside an infographic. The short names save tokens; the tool's own field names work too. */
export interface InfographicChart {
  type?: string
  x?: string
  y?: string
  series?: string
  agg?: string
  size?: string
  target?: string
  facet?: string
  highlight?: string[]
  marks?: Array<{ label: string, at?: string, to?: string, y?: number }>
  xAxisField?: string
  yAxisField?: string
  seriesField?: string
  aggregation?: string
}

/** One block of an infographic: exactly one of `text` … `code`, plus how it sits on the page. */
export interface InfographicBlock {
  /** A paragraph; `**bold**` and facts such as `{sum revenue}` */
  text?: string
  /** Big numbers, each `"value | label | note"` */
  stats?: string[]
  chart?: InfographicChart
  /** Arrows showing which groups drove a change between two periods */
  why?: { by: string, y: string, over: string, from?: string, to?: string }
  /** A stream that narrows step by step, with the people who left peeling off */
  leak?: { step: string, y: string }
  /** Shares as 100 dots */
  dots?: { by: string, y: string, highlight?: string[] }
  /** One dot per row along a scale, with the outliers named */
  swarm?: { label: string, y: string, by?: string, highlight?: string[] }
  /** Freeform markup, drawn in the sandbox; facts are filled in */
  html?: string
  css?: string
  /** Freeform JavaScript with real D3, run in the sandbox */
  code?: string
  title?: string
  note?: string
  /** Side by side with the next block on wide pages */
  w?: 'half' | 'third'
  /** Height in pixels, for `chart` and `code` */
  h?: number
}

/** Declarative multi-layer D3 visualization spec (safe JSON, unlimited visual compositions) or sandboxed custom D3 code. */
export interface CustomD3Spec {
  /** Optional geographic basemap (`world` | `us-states` | `auto`); overlays layers at region centroids. */
  geography?: ChartGeography
  /** Column holding country, US state, or sales-region names when `geography` is set. */
  geoField?: string
  /** Optional facet column to repeat this multi-layer spec as small multiples. */
  facet?: string
  /** Number of columns in the small-multiples grid (default: auto 2–4). */
  facetColumns?: number
  /** Share identical Y-axis scales across faceted panels (default: true). */
  sharedYAxis?: boolean
  /** Optional title for the secondary right Y-axis when any layer sets `yAxis: 'right'`. */
  rightYTitle?: string
  /** Start Y-axis at 0 by default when all values are non-negative. */
  startAtZero?: boolean
  /** Declarative Grammar-of-Graphics layers (default safe JSON mode). */
  layers?: CustomD3Layer[]
  /**
   * Sandboxed custom D3/SVG script escape hatch. Runs inside a CSP-locked `<iframe sandbox="allow-scripts">`
   * with zero parent DOM/cookie/network access and receives
   * `({ root, svg, d3, data, width, height, theme, fmt })`.
   */
  code?: string
  /**
   * A ready-made infographic worked out from the chart's own fields: `why` explains a change
   * (x = period, y = measure, series = group), `leak` shows where people drop out (x = step, y = count).
   */
  story?: 'why' | 'leak'
  /** Periods the `why` story compares; first and last when left out */
  from?: string
  to?: string
  /** An infographic composed block by block; follows `story` when both are given */
  blocks?: InfographicBlock[]
  /** Freeform markup, drawn in the sandbox */
  html?: string
  css?: string
  /** Small line above the headline */
  kicker?: string
  /** Sentence under the headline */
  dek?: string
}

/** Where a choropleth draws. `'auto'` picks from the region names in the data. */
export type ChartGeography = 'auto' | 'world' | 'us-states'

export type ChartAggregation = 'sum' | 'count' | 'avg' | 'min' | 'max' | 'countDistinct'

/** Field classification for chart building */
export type FieldRole = 'dimension' | 'measure' | 'temporal'

/**
 * Override auto-detected field roles for chart building.
 * Maps field names to explicit roles.
 *
 * Useful when the heuristic misclassifies low-cardinality numeric columns
 * (e.g. Likert scores 1-5) as dimensions instead of measures.
 *
 * @example
 * ```tsx
 * <DataGrid
 *   data={data}
 *   fieldRoleOverrides={{
 *     "Answer Score": "measure",
 *     "Question Order": "dimension",
 *   }}
 * />
 * ```
 */
export type FieldRoleOverrides = Record<string, FieldRole>

/** A field configured for chart use */
export interface ChartField {
  field: string
  label?: string
  role: FieldRole
  /** Aggregation to apply (for measures) */
  aggregation?: ChartAggregation
}

/** Chart configuration built via drag and drop */
export interface ChartConfig {
  /** Chart type to render */
  type: ChartType
  /** Field for X-axis (category/dimension) */
  xAxis?: ChartField
  /** Field for Y-axis (measure/value) */
  yAxis?: ChartField
  /** Field for series/grouping (creates multiple series) */
  seriesField?: ChartField
  /** Field for bubble size (scatter/bubble charts) */
  sizeField?: ChartField
  /** Field for color encoding */
  colorField?: ChartField
  /** Comparative target measure (bullet & lollipop/dumbbell charts) */
  targetField?: ChartField
  /** Optional facet dimension: splits any chart into a small-multiples trellis grid with shared Y-axes */
  facetField?: ChartField
  /** Explicit OHLC / volume columns for `candlestick` stock charts (auto-detected if omitted) */
  openField?: string
  highField?: string
  lowField?: string
  closeField?: string
  volumeField?: string
  /** Additional configuration options */
  options?: ChartOptions
}

/**
 * Built-in chart presets. The first five are palettes; the unified ones
 * (`'paper'` onward) also change how charts are drawn (see `getChartLook`).
 */
export type ChartThemePreset
  = | 'code' | 'daylight' | 'sand' | 'graphite'
    | 'phosphor' | 'nord' | 'thermal' | 'mono'
    | 'paper' | 'greenbar' | 'onebit' | 'crt-amber' | 'crt-green'
    | ExtendedThemeId

/** Category sort order for charts ('data' preserves active DataGrid row order) */
export type ChartSortOrder = 'value-desc' | 'value-asc' | 'label-asc' | 'label-desc' | 'data'

/**
 * A mark that ties a chart to the reader's question. `at` alone is an event (a labelled line, with
 * the average before and after), `at` + `to` a shaded range, `y` alone a target line, and
 * `at` + `y` a note on one point.
 */
export interface ChartMark {
  label: string
  /** Category or date on the X axis; a number on scatter and bubble charts */
  at?: string | number
  /** End of a range that starts at `at` */
  to?: string | number
  /** Value on the measure axis */
  y?: number
}

/** Visual and display options for charts */
/** Points on line and area charts: `auto` on short series only, `none`, or `all`. */
export type ChartMarkers = 'auto' | 'none' | 'all'

export interface ChartOptions {
  /** Built-in chart preset (see `ChartThemePreset`) */
  chartTheme?: ChartThemePreset
  /** Category sort order ('value-desc' | 'value-asc' | 'label-asc' | 'label-desc' | 'data') */
  sortOrder?: ChartSortOrder
  /** Show data labels on chart */
  showDataLabels?: boolean
  /**
   * Points on line and area charts. `auto` (default) draws them only on short series, where each
   * one is a reading worth seeing; on long ones only the hovered point shows.
   */
  markers?: ChartMarkers
  /** Show legend */
  showLegend?: boolean
  /** Legend position */
  legendPosition?: 'top' | 'bottom' | 'left' | 'right'
  /** Enable chart animations */
  animated?: boolean
  /** Custom color palette */
  colors?: string[]
  /** Chart title */
  title?: string
  /** X-axis title */
  xAxisTitle?: string
  /** Y-axis title */
  yAxisTitle?: string
  /** Stacking mode for bar/area charts */
  stacked?: boolean
  /** Streamgraph / stacked-area mode: `'normalize'` (100% share, default), `'zero'`, or `'wiggle'` silhouette */
  stackMode?: 'normalize' | 'zero' | 'wiggle'
  /** Number of columns when `facetField` small multiples are active (default: auto 2–4) */
  facetColumns?: number
  /** Share identical Y-axis scales across small-multiple facets (default: true) */
  sharedYAxis?: boolean
  /** Show grid lines */
  showGrid?: boolean
  /** Start numeric Y-axis at 0 when all values are non-negative (default: true, best-practice baseline) */
  startAtZero?: boolean
  /** Declarative multi-layer D3 spec for `type: 'custom'` charts */
  customSpec?: CustomD3Spec
  /** Enable zoom */
  enableZoom?: boolean
  /** Number format for values */
  valueFormat?: 'number' | 'percent' | 'currency'
  /** Simple moving average window sizes drawn over `candlestick` (e.g. `[10, 20]` or `[20, 50]`) */
  movingAverages?: number[]
  /** Show synced bottom volume sub-panel on `candlestick` when a volume column is available (default: true) */
  showVolume?: boolean
  /** Series transform for line/area comparisons (`indexed100` base-100, `pctChange` %, `drawdown` % from peak) */
  valueTransform?: ChartValueTransform
  /** Decimal places for values */
  decimals?: number
  /** Map to draw for choropleths (default `'auto'`) */
  geography?: ChartGeography
  /** Show the computed takeaway headline and callouts (default `true`) */
  annotations?: boolean
  /**
   * `'highlight'` (default, the house style) draws the marks the
   * takeaway is about in the accent and everything else muted; `'palette'`
   * gives every series its own palette colour.
   */
  emphasis?: 'highlight' | 'palette'
  /** Series or categories to draw in full colour while the rest step back */
  highlight?: string[]
  /** Events, ranges, targets and notes drawn on bar, line, area, scatter and bubble charts */
  marks?: ChartMark[]
  /** Bar direction; `'auto'` (default) turns bars sideways when their labels would not fit below */
  orientation?: 'auto' | 'vertical' | 'horizontal'
  /** Source line under the chart, e.g. a file or dataset name */
  source?: string
  /** Optional note under the chart ("Note: …"), e.g. a definition or caveat */
  footnote?: string
  /**
   * `'editorial'` (default) sets the title in the theme's display
   * face with a dek; `'deck'` is for consulting slides: plain action title,
   * no dek, and "Note:" / "Source:" lines under the chart.
   */
  variant?: 'editorial' | 'deck'
}

/** Information about a field for chart building */
export interface ChartFieldInfo {
  field: string
  label: string
  role: FieldRole
  /** Data type detected from values */
  dataType: 'string' | 'number' | 'date' | 'boolean'
  /** Number of unique values (useful for dimension suitability) */
  uniqueCount: number
  /** Sample values for preview */
  sampleValues: unknown[]
  /** Min value (for numeric fields) */
  min?: number
  /** Max value (for numeric fields) */
  max?: number
}

/** Which engine draws a chart type. Both load lazily on first use. */
export type ChartRenderer = 'echarts' | 'd3'

/** ChartConfig keys a drop zone can fill beyond the two axes. */
export type ChartExtraSlot = 'seriesField' | 'colorField'
export type ChartSizeSlot = 'sizeField' | 'targetField'

/** Labels for the Chart Builder drop zones of one chart type. */
export interface ChartZoneLabels {
  xAxis: string
  xAxisPlaceholder: string
  yAxis: string
  yAxisPlaceholder: string
  /** Optional grouping / intensity zone */
  extra?: { slot: ChartExtraSlot, label: string, placeholder: string }
  /** Optional numeric zone (bubble size, bullet target) */
  size?: { slot: ChartSizeSlot, label: string, placeholder: string }
}

/** How text-only hosts show a chart type they cannot draw. */
export interface ChartTerminalFallback {
  as: 'bar' | 'line'
  note: string
}

/** Chart type metadata for UI */
export interface ChartTypeInfo {
  type: ChartType
  label: string
  category?: ChartCategory
  icon: string
  description: string
  renderer: ChartRenderer
  /** Loose names accepted by `resolveChartType` (e.g. 'map' for choropleth) */
  aliases: string[]
  zones: ChartZoneLabels
  /** Options applied when this type is chosen and the user has not set them */
  defaults?: Partial<ChartOptions>
  /** Set for types a terminal card cannot draw directly */
  terminalFallback?: ChartTerminalFallback
  /** Required field roles */
  requiredFields: FieldRole[]
  /** Optional field roles */
  optionalFields: FieldRole[]
  /** Guidance text for building this chart */
  guidance: string
  /** Best suited for this type of analysis */
  bestFor: string[]
}

/**
 * Pre-processed data ready for chart rendering. In line and area charts a series has `null`
 * where it has no rows for a category, so the line breaks there instead of dropping to zero.
 */
export interface ChartData<Value = number | null> {
  /** Category labels (x-axis values) */
  categories: string[]
  /** Data series */
  series: ChartSeries<Value>[]
}

/** A single data series for charts */
export interface ChartSeries<Value = number | null> {
  name: string
  data: Value[]
  /** For bubble charts: additional data dimensions */
  extra?: Record<string, unknown>[]
}

// ============================================================================
// AI Data Analyst Types
// ============================================================================

/** Supported AI providers */
export type AIProvider = 'anthropic' | 'openai' | 'openrouter'

/** Result from a custom query executor */
export interface QueryExecutorResult {
  /** Query results as an array of records */
  data: Record<string, unknown>[]
  /** Number of rows returned */
  rowCount: number
  /** Whether results were truncated */
  truncated?: boolean
  /** Error message if query failed */
  error?: string
}

/** Custom function to execute SQL queries (e.g., using DuckDB client-side) */
export type QueryExecutor = (sql: string, table: string) => Promise<QueryExecutorResult>

/** Custom function to load data for a data source (called when user selects a source) */
export type DataSourceLoader = (dataSourceId: string) => Promise<{
  data: Record<string, unknown>[]
  schema?: AITableSchema
}>

/**
 * AI Analyst configuration passed to DataGrid
 *
 * ## Server-Side Mode (Recommended)
 *
 * Use a single `endpoint` that handles everything:
 *
 * ```typescript
 * // Frontend
 * <DataGrid
 *   :data="[]"
 *   :ai-analyst="{ endpoint: '/api/tinypivot' }"
 * />
 *
 * // Backend (Next.js App Router)
 * import { createTinyPivotHandler } from '@smallwebco/tinypivot-server'
 * export const POST = createTinyPivotHandler()
 * ```
 *
 * Set `DATABASE_URL` and `AI_API_KEY` in your environment.
 *
 * ## Demo Mode (Client-Side DuckDB)
 *
 * For demos, use `dataSources`, `queryExecutor`, and `dataSourceLoader`.
 * See the TinyPivot demo for an example.
 */
export interface AIAnalystConfig {
  /**
   * Enable the AI Analyst feature (default: true if endpoint is provided)
   */
  enabled?: boolean

  /**
   * TinyPivot API endpoint that handles everything:
   * - Table discovery
   * - Schema introspection
   * - Query execution
   * - AI chat
   *
   * Use with `createTinyPivotHandler` from @smallwebco/tinypivot-server.
   *
   * @example '/api/tinypivot'
   */
  endpoint?: string

  // === DEMO MODE: Client-side DuckDB ===

  /**
   * Available data sources (for demo/client-side mode only)
   * Not needed when using `endpoint` - tables are auto-discovered.
   */
  dataSources?: AIDataSource[]

  /**
   * Custom query executor (for client-side DuckDB demos)
   */
  queryExecutor?: QueryExecutor

  /**
   * Custom data source loader (for client-side DuckDB demos)
   */
  dataSourceLoader?: DataSourceLoader

  /**
   * Enable demo mode with canned responses (no real AI calls)
   */
  demoMode?: boolean

  // === Common options ===

  /**
   * Maximum rows to return from queries
   * @default 10000
   */
  maxRows?: number

  /**
   * Session ID for conversation continuity
   */
  sessionId?: string

  /**
   * Persist conversations to localStorage
   * @default false
   */
  persistToLocalStorage?: boolean

  /**
   * AI model display name to show in the UI
   * Purely cosmetic - doesn't affect which model is used.
   * @example "Claude 3.5 Sonnet"
   */
  aiModelName?: string
}

/** A database table/data source available for AI queries */
export interface AIDataSource {
  /** Unique identifier for this data source */
  id: string
  /** Database table name */
  table: string
  /** Display name shown in UI */
  name: string
  /** Description to help AI understand the data context */
  description?: string
  /** Column overrides for auto-discovered schema */
  columns?: AIColumnOverride[]
}

/** Override settings for auto-discovered columns */
export interface AIColumnOverride {
  /** Column name in the database */
  name: string
  /** Rich description to help AI understand the column */
  description?: string
  /** Hide this column from AI queries */
  hidden?: boolean
}

/** Schema for a database table (auto-discovered or provided) */
export interface AITableSchema {
  /** Table name */
  table: string
  /** Column definitions */
  columns: AIColumnSchema[]
}

/** Schema for a database column */
export interface AIColumnSchema {
  /** Column name */
  name: string
  /** Data type */
  type: 'string' | 'number' | 'date' | 'boolean' | 'unknown'
  /** Whether column allows null values */
  nullable: boolean
  /** Rich description for AI context */
  description?: string
}

/** A message in the AI conversation */
export interface AIMessage {
  /** Unique message identifier */
  id: string
  /** Message sender role */
  role: 'user' | 'assistant' | 'system'
  /** Message content */
  content: string
  /** Unix timestamp when message was created */
  timestamp: number
  /** Additional metadata about the message */
  metadata?: AIMessageMetadata
}

/** Metadata attached to AI messages */
export interface AIMessageMetadata {
  /** SQL query if this message triggered a database query */
  query?: string
  /** Number of rows returned */
  rowCount?: number
  /** Error message if query failed */
  error?: string
  /** Duration of query execution in ms */
  duration?: number
  /** Data source ID that was queried */
  dataSourceId?: string
  /** Query result data (for displaying in preview) */
  data?: Record<string, unknown>[]
}

/** A conversation session with the AI */
export interface AIConversation {
  /** Unique conversation identifier */
  id: string
  /** Messages in the conversation */
  messages: AIMessage[]
  /** Currently selected data source ID */
  dataSourceId?: string
  /** Unix timestamp when conversation was created */
  createdAt: number
  /** Unix timestamp when conversation was last updated */
  updatedAt: number
}

// ============================================================================
// AI Analyst API Contracts (for server package and custom implementations)
// ============================================================================

/** Request to execute a SQL query */
export interface QueryRequest {
  /** SQL query to execute (SELECT only) */
  sql: string
  /** Table name (for validation against whitelist) */
  table: string
  /** Parameterized values for the query */
  params?: unknown[]
}

/** Response from a SQL query execution */
export interface QueryResponse {
  /** Whether the query succeeded */
  success: boolean
  /** Query result data */
  data?: Record<string, unknown>[]
  /** Number of rows returned */
  rowCount?: number
  /** Error message if query failed */
  error?: string
  /** Whether results were truncated due to maxRows limit */
  truncated?: boolean
  /** Query execution time in ms */
  duration?: number
}

/** Request to the AI proxy endpoint */
export interface AIProxyRequest {
  /** Conversation messages */
  messages: Array<{ role: 'user' | 'assistant' | 'system', content: string }>
  /** Model to use (optional, provider-specific default) */
  model?: string
}

/** Response from the AI proxy endpoint */
export interface AIProxyResponse {
  /** AI response content */
  content: string
  /** Error message if request failed */
  error?: string
}

/** Request to discover schema for tables */
export interface SchemaRequest {
  /** Table names to introspect */
  tables: string[]
}

/** Response with discovered schemas */
export interface SchemaResponse {
  /** Discovered table schemas */
  schemas: AITableSchema[]
  /** Error message if discovery failed */
  error?: string
}

// ============================================================================
// Unified Database Endpoint Types (for simplified databaseEndpoint mode)
// ============================================================================

/** Request to the unified database endpoint */
export interface DatabaseEndpointRequest {
  /** Action to perform */
  action: 'list-tables' | 'get-schema' | 'query'
  /** Table names for schema discovery (action: 'get-schema') */
  tables?: string[]
  /** SQL query (action: 'query') */
  sql?: string
  /** Primary table being queried (action: 'query') */
  table?: string
  /** Query parameters (action: 'query') */
  params?: unknown[]
}

/** Response from list-tables action */
export interface ListTablesResponse {
  /** List of available tables */
  tables: Array<{
    /** Table name */
    name: string
    /** Optional description for AI context */
    description?: string
  }>
  /** Error message if request failed */
  error?: string
}

// ============================================================================
// AI Analyst Event Types
// ============================================================================

/** Event emitted when AI loads data into the grid */
export interface AIDataLoadedEvent {
  /** The data that was loaded */
  data: Record<string, unknown>[]
  /** The SQL query that produced this data */
  query: string
  /** Data source that was queried */
  dataSourceId: string
  /** Number of rows returned */
  rowCount: number
}

/** Event emitted when the conversation updates */
export interface AIConversationUpdateEvent {
  /** The updated conversation */
  conversation: AIConversation
}

/** Event emitted when a query is executed */
export interface AIQueryExecutedEvent {
  /** The SQL query that was executed */
  query: string
  /** Number of rows returned */
  rowCount: number
  /** Query execution duration in ms */
  duration: number
  /** Data source that was queried */
  dataSourceId: string
  /** Whether the query succeeded */
  success: boolean
  /** Error message if query failed */
  error?: string
}

/** Event emitted when an AI error occurs */
export interface AIErrorEvent {
  /** Error message */
  message: string
  /** The query that caused the error (if applicable) */
  query?: string
  /** Error type classification */
  type: 'query' | 'ai' | 'network' | 'validation'
}

// ============================================================================
// Drill-Through Types
// ============================================================================

/**
 * Describes the cell slice that was drilled through — used to build UI titles
 * such as "West × Q3 — Sum of sales = 1,234 · 42 rows".
 */
export interface DrillThroughDescriptor {
  /** Row-field path for the drilled cell (e.g. ['West', 'Widgets']). Empty = grand total axis. */
  rowPath: string[]
  /** Column-field path for the drilled cell (e.g. ['Q3']). Empty = grand total axis. */
  columnPath: string[]
  /** The value field name (e.g. 'sales') */
  valueField: string
  /** The aggregation function applied (e.g. 'sum') */
  aggregation: AggregationFunction
  /** Pre-formatted aggregation result (e.g. '1,234') — from formatAggregatedValue */
  formattedValue: string
  /** Number of source rows matching this slice */
  rowCount: number
}

/**
 * Result returned by getDrillThroughRows — contains the filtered source rows
 * and a descriptor that summarises the slice for UI display.
 */
export interface DrillThroughResult {
  /** Source data rows that match the drilled cell's row+column path filter */
  rows: Record<string, unknown>[]
  /** Descriptor summarising the cell slice for UI title/header */
  descriptor: DrillThroughDescriptor
}
