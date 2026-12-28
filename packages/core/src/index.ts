/**
 * TinyPivot Core
 * Framework-agnostic core logic for pivot tables and data grids
 *
 * @packageDocumentation
 */

// AI Data Analyst
export {
  // Session management
  addMessageToConversation,
  // Prompt engineering
  buildResultsSummary,
  buildSystemPrompt,
  buildUserMessage,
  createAssistantMessage,
  createConversation,
  createSystemMessage,
  createUserMessage,
  // Demo mode
  DEMO_DATA_SOURCES,
  DEMO_SCENARIOS,
  DEMO_SCHEMAS,
  deserializeConversation,
  extractSQLFromResponse,
  findDemoResponse,
  generateMessageId,
  generateSessionId,
  getConversationStats,
  getDefaultDemoResponse,
  getDemoSchema,
  getInitialDemoData,
  getLatestConversationData,
  getMessagesForAPI,
  serializeConversation,
  setConversationDataSource,
  stripSQLFromContent,
  trimConversation,
  validateSQLSafety,
} from './ai/index.js'
export type { DemoScenario, DemoTrigger } from './ai/index.js'

// Chart Utilities
export {
  aggregateByCategory,
  aggregateValues,
  analyzeFieldsForChart,
  applySeriesValueTransform,
  AUTO_MARKER_MAX_POINTS,
  buildChartStory,
  BULLET_MAX_ROWS,
  BULLET_NEAR_RATIO,
  categoryNoun,
  CHART_AGGREGATIONS,
  CHART_CATEGORY_LABELS,
  CHART_CATEGORY_ORDER,
  CHART_COLORS,
  CHART_FONT_MONO,
  CHART_FONT_SANS,
  CHART_FONT_SERIF,
  CHART_MARKER_OPTIONS,
  CHART_SETTLE_EVENT,
  CHART_THEME_IDS,
  CHART_THEME_PRESETS,
  CHART_TYPE_CATEGORIES,
  CHART_TYPE_IDS,
  CHART_TYPES,
  chartEngine,
  chartFootnote,
  chartKicker,
  chartMarkers,
  commonLabelPrefix,
  compareLabels,
  computeCategoryAxisLayout,
  createDefaultChartConfig,
  createMeasureReader,
  describeUnmatchedRegions,
  detectFieldRole,
  detectGeography,
  detectPercentScale,
  expandDistinctPalette,
  extractSeriesYValues,
  formatCategoryAxisLabel,
  formatChartValue,
  formatCompactChartValue,
  formatFieldLabel,
  formatPeriodLabel,
  generateChartStorageKey,
  getChartGuidance,
  getChartRenderer,
  getChartThemeColors,
  getChartTypeInfo,
  getChartZoneLabels,
  getD3ChartTheme,
  getEffectiveChartOptions,
  groupChartTypesByCategory,
  HIERARCHY_MAX_LEAVES,
  inferChartValueFormat,
  isChartConfigValid,
  isD3ChartConfig,
  isD3ChartType,
  loadChartConfig,
  LOLLIPOP_MAX_ROWS,
  matchRegion,
  matchRegions,
  mixColor,
  normalizeRegionName,
  parseNumericCell,
  processChartData,
  processChartDataForBoxplot,
  processChartDataForBullet,
  processChartDataForBump,
  processChartDataForCalendar,
  processChartDataForChoropleth,
  processChartDataForHeatmap,
  processChartDataForHierarchy,
  processChartDataForLollipop,
  processChartDataForMarimekko,
  processChartDataForNetwork,
  processChartDataForPie,
  processChartDataForSankey,
  processChartDataForScatter,
  processChartDataForSlope,
  processChartDataForStreamgraph,
  processChartDataForWaterfall,
  regionDisplayName,
  resolveChartMarks,
  resolveChartPercentScale,
  resolveChartSortOrder,
  resolveChartType,
  reviewChart,
  saveChartConfig,
  shouldStartYAxisAtZero,
  sortCategoryEntries,
  US_STATE_ROWS,
} from './chart/index.js'

export type {
  BoxplotData,
  BoxplotGroup,
  BulletData,
  BulletRow,
  BulletStatus,
  BumpData,
  BumpPoint,
  BumpSeries,
  CalendarCell,
  CalendarData,
  CalendarYearData,
  CategoryEntry,
  ChartAdvice,
  ChartAdviceRule,
  ChartStory,
  ChartTypeGroup,
  ChoroplethData,
  D3ChartTheme,
  HierarchyData,
  HierarchyNode,
  LollipopData,
  LollipopRow,
  MarimekkoColumn,
  MarimekkoData,
  MarimekkoTile,
  MatchedRegion,
  NetworkData,
  NetworkLinkData,
  NetworkNodeData,
  RegionKind,
  RegionMatch,
  RegionMatchResult,
  ResolvedGeography,
  SankeyData,
  SankeyLinkData,
  SankeyNodeData,
  SlopeData,
  SlopeRow,
  StreamgraphData,
  WaterfallData,
  WaterfallStep,
} from './chart/index.js'
export type { HeatmapSeriesData, ScatterPoint, ScatterSeriesData } from './chart/index.js'

// Export Utilities
export {
  buildGridWorkbook,
  buildPivotWorkbook,
  coerceReadCell,
  copyToClipboard,
  detectXlsxHeaderFromRows,
  exportPivotToCSV,
  exportPivotToXLSX,
  exportToCSV,
  exportToXLSX,
  extractReadmeLines,
  formatSelectionForClipboard,
  inspectXlsxBuffer,
  isReadmeSheetName,
  readXlsxBuffer,
  resolveExcelJS,
} from './export/index.js'
export type { PivotExportData, SourceData, XlsxInspectResult, XlsxReadResult, XlsxSampleRow, XlsxSheetSummary } from './export/index.js'

export { resolveFacts, withoutFacts } from './infographic/facts.js'

export type { FactResult } from './infographic/facts.js'

export { checkInfographic, INFOGRAPHIC_GUIDE, isInfographicConfig, patchBlocks } from './infographic/spec.js'
export type { InfographicCheck } from './infographic/spec.js'

// Layout
export { FILL_SNAP_PX, heightToFill, isNarrowGrid, measureFill, NARROW_GRID_PX, snapToFill } from './layout/index.js'

export type { FillGeometry } from './layout/index.js'

// License Management
export {
  canUseAIAnalyst,
  canUseCharts,
  canUseDrillThrough,
  canUsePivot,
  canUseXlsxExport,
  configureLicenseSecret,
  getDemoLicenseInfo,
  getFreeLicenseInfo,
  isLicenseExpired,
  isPro,
  LICENSE_PUBLIC_KEY_PEM,
  logProRequired,
  parseLicenseExpiryDate,
  parseLicenseKey,
  shouldShowWatermark,
  validateLicenseKey,
} from './license/index.js'
export type { ParsedLicenseKey } from './license/index.js'

// Pivot Table Logic
export {
  addCalculatedField,
  aggregate,
  AGGREGATION_OPTIONS,
  // Axis value filters
  applyFieldFilters,
  CALCULATED_FIELD_PRESETS,
  computeAvailableFields,
  computePivotResult,
  evaluateFormula,
  evaluateSimpleFormula,
  formatAggregatedValue,
  formatCalculatedValue,
  // Calculated Fields & Formulas
  FORMULA_FUNCTIONS,
  generateStorageKey,
  getAggregationLabel,
  getAggregationSymbol,
  // Drill-Through
  getDrillThroughRows,
  getFieldUniqueValues,
  getUnassignedFields,
  isConfigValidForFields,
  isPivotConfigured,
  loadCalculatedFields,
  loadPivotConfig,
  parseFormula,
  parsePathKey,
  // Simple Formula (field-level calculations)
  parseSimpleFormula,
  pathKey,
  removeCalculatedField,
  // Calculated Fields Storage
  saveCalculatedFields,
  savePivotConfig,
  stringifyPivotValue,
  validateFormula,
  validateSimpleFormula,
} from './pivot/index.js'

export type { ComputePivotOptions, FormulaFunction } from './pivot/index.js'

// Grouped pivot layout helpers
export { computeRowSpans } from './pivot/rowspan.js'
export type { RowSpanCell } from './pivot/rowspan.js'

// Selection
export { isInSelection, selectionBounds, selectionCellClass } from './selection/index.js'
export type { CellPosition } from './selection/index.js'
// Unified themes
export {
  chartGlowApplies,
  chartPatternFill,
  contrastRatio,
  EXTENDED_THEME_IDS,
  EXTENDED_THEMES,
  getChartLook,
  getExtendedThemeCssVars,
  isDarkTheme,
  isExtendedTheme,
  isModernTheme,
  isUnifiedTheme,
  resolveChartTheme,
  TERMINAL_PALETTES,
  UNIFIED_THEME_IDS,
} from './theme/index.js'

export type {
  ChartFillMode,
  ChartGlow,
  ChartLook,
  ChartPatternStyle,
  ExtendedThemeDef,
  ExtendedThemeId,
  Rgb,
  TerminalPalette,
  UnifiedThemeId,
} from './theme/index.js'
// Types
export type {
  ActiveFilter,
  // Pivot Types
  AggregationFunction,
  // AI Data Analyst Types
  AIAnalystConfig,
  AIColumnOverride,
  AIColumnSchema,
  AIConversation,

  AIConversationUpdateEvent,
  AIDataLoadedEvent,
  AIDataSource,
  AIErrorEvent,
  AIMessage,
  AIMessageMetadata,
  AIProvider,
  AIProxyRequest,
  AIProxyResponse,

  AIQueryExecutedEvent,
  AITableSchema,
  CalculatedField,
  CellClickEvent,
  // Chart Types
  ChartAggregation,
  ChartCategory,
  ChartConfig,
  ChartData,
  ChartExtraSlot,
  ChartField,
  ChartFieldInfo,
  ChartGeography,
  ChartMark,
  ChartMarkers,
  ChartOptions,
  ChartRenderer,
  ChartSeries,
  ChartSizeSlot,
  ChartSortOrder,
  ChartTerminalFallback,
  ChartThemePreset,
  ChartType,

  ChartTypeInfo,
  ChartValueTransform,
  ChartZoneLabels,
  ColumnFilter,
  ColumnFilterValue,

  // Grid Types
  ColumnStats,
  CopyEvent,
  CustomAggregationFn,
  CustomD3Layer,
  CustomD3Mark,
  CustomD3Spec,
  CustomD3Transform,
  // Unified Database Endpoint Types
  DatabaseEndpointRequest,
  // Component Props Types
  DataGridProps,
  DataGridViewMode,
  DateFormat,
  DateRange,
  DrillThroughDescriptor,
  DrillThroughResult,
  ExportEvent,
  ExportOptions,

  FieldRole,
  FieldRoleOverrides,
  FieldStats,
  // Event Types
  FilterEvent,
  GridOptions,
  InfographicBlock,

  InfographicChart,
  LicenseFeatures,
  LicenseInfo,
  // License Types
  LicenseType,
  ListTablesResponse,
  NumberFormat,
  NumericRange,
  // Feature Types
  PaginationOptions,
  PivotCell,
  PivotConfig,
  PivotField,
  PivotGroupStart,
  PivotLayout,
  PivotResult,
  PivotRowMeta,
  PivotTableProps,
  PivotValueField,
  QueryRequest,
  QueryResponse,
  ResolvedTheme,
  RowSelectionChangeEvent,
  SchemaRequest,
  SchemaResponse,
  SelectionBounds,
  SelectionChangeEvent,
  SortEvent,
  Theme,
  XlsxExportOptions,
} from './types/index.js'
// Type Guards
export { isDateRange, isNumericRange } from './types/index.js'
// Utility Functions
export {
  clamp,
  debounce,
  describeFilter,
  detectColumnType,
  detectFieldType,
  formatCellValue,
  formatDate,
  formatNumber,
  getColumnUniqueValues,
  getDatePlaceholder,
  looksLikeDate,
  makeKey,
  naturalSort,
  parseDateInput,
  parseKey,
} from './utils/index.js'
