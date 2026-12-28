<script setup lang="ts">
import type {
  AIAnalystConfig,
  AIConversationUpdateEvent,
  AIDataLoadedEvent,
  AIErrorEvent,
  AIQueryExecutedEvent,
  CalculatedField,
  ChartConfig,
  ChartThemePreset,
  DataGridViewMode,
  DateFormat,
  DrillThroughResult,
  NumberFormat,
  PivotConfig as PivotConfigType,
  PivotLayout,
  Theme,
} from '@smallwebco/tinypivot-core'
import { selectionBounds as boundsBetween, canUseDrillThrough, formatDate as coreFormatDate, formatNumber as coreFormatNumber, describeFilter, getDrillThroughRows, getFieldUniqueValues, heightToFill, isNarrowGrid, loadCalculatedFields, measureFill, saveCalculatedFields, selectionCellClass, snapToFill } from '@smallwebco/tinypivot-core'
/**
 * TinyPivot - Main DataGrid Component
 * Excel-like data grid with optional pivot table functionality
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useExcelGrid } from '../composables/useExcelGrid'
import {
  copyToClipboard,
  exportPivotToCSV,
  exportPivotToXLSX,
  exportToCSV,
  exportToXLSX,
  formatSelectionForClipboard,
} from '../composables/useGridFeatures'
import { useLicense } from '../composables/useLicense'
import { usePivotTable } from '../composables/usePivotTable'
import AIAnalyst from './AIAnalyst.vue'
import ChartBuilder from './ChartBuilder.vue'
import ColumnFilter from './ColumnFilter.vue'
import DrillThroughModal from './DrillThroughModal.vue'
import ExportMenu from './ExportMenu.vue'
import FilterBar from './FilterBar.vue'
import PivotConfig from './PivotConfig.vue'
import PivotSkeleton from './PivotSkeleton.vue'

const props = withDefaults(defineProps<{
  data: Record<string, unknown>[]
  loading?: boolean
  rowHeight?: number
  headerHeight?: number
  fontSize?: 'xs' | 'sm' | 'base'
  showPivot?: boolean
  // Feature props
  enableExport?: boolean
  enableSearch?: boolean
  enablePagination?: boolean
  pageSize?: number
  enableColumnResize?: boolean
  enableClipboard?: boolean
  theme?: Theme
  stripedRows?: boolean
  exportFilename?: string
  enableVerticalResize?: boolean
  initialHeight?: number
  minHeight?: number
  maxHeight?: number
  /**
   * Fill the parent's height and follow it as it resizes. Dragging the bottom edge sets a fixed
   * height; dragging it back to the parent's bottom fills again.
   */
  fillHeight?: boolean
  /** AI Data Analyst configuration (Pro feature, disabled by default) */
  aiAnalyst?: AIAnalystConfig
  /** Number display format */
  numberFormat?: NumberFormat
  /** Date display format */
  dateFormat?: DateFormat
  /** Override auto-detected chart field roles per column name */
  fieldRoleOverrides?: Record<string, import('@smallwebco/tinypivot-core').FieldRole>
  /** Enable row group collapse/expand (default true) */
  enableDrillDown?: boolean
  /** Enable drill-through on double-click (Pro feature, default true) */
  enableDrillThrough?: boolean
  /** Pivot row layout: 'grouped' merges repeated parent cells, 'tabular' repeats every value */
  pivotLayout?: PivotLayout
  /** Optional controlled/initial active view mode ('grid' | 'pivot' | 'chart' | 'ai') */
  viewMode?: DataGridViewMode
  /** Optional initial or programmatically updated pivot configuration */
  pivotConfig?: Partial<PivotConfigType>
  /** Optional initial or programmatically updated chart configuration */
  chartConfig?: Partial<ChartConfig>
  /** Optional visual palette preset for charts ('code' | 'phosphor' | 'nord' | 'thermal' | 'mono') */
  chartTheme?: ChartThemePreset
  /** Dashboard filters: a control per field above every view, narrowing the grid, pivot and chart together */
  filterFields?: string[]
}>(), {
  loading: false,
  rowHeight: 36,
  headerHeight: 40,
  fontSize: 'xs',
  showPivot: true,
  // Feature defaults
  enableExport: true,
  enableSearch: true,
  enablePagination: false,
  pageSize: 50,
  enableColumnResize: true,
  enableClipboard: true,
  theme: 'light',
  stripedRows: true,
  exportFilename: 'data-export.csv',
  enableVerticalResize: true,
  initialHeight: 600,
  minHeight: 300,
  maxHeight: 1200,
  fillHeight: false,
  aiAnalyst: undefined,
  numberFormat: 'us',
  dateFormat: 'iso',
  enableDrillDown: true,
  enableDrillThrough: true,
  pivotLayout: 'grouped',
})

const emit = defineEmits<{
  (e: 'cellClick', payload: { row: number, col: number, value: unknown, rowData: Record<string, unknown> }): void
  (e: 'selectionChange', payload: { cells: Array<{ row: number, col: number }>, values: unknown[] }): void
  (e: 'export', payload: { rowCount: number, filename: string }): void
  (e: 'copy', payload: { text: string, cellCount: number }): void
  // AI Analyst events
  (e: 'aiDataLoaded', payload: AIDataLoadedEvent): void
  (e: 'aiConversationUpdate', payload: AIConversationUpdateEvent): void
  (e: 'aiQueryExecuted', payload: AIQueryExecutedEvent): void
  (e: 'aiError', payload: AIErrorEvent): void
  // Drill-down/through events
  (e: 'collapseChange', payload: string[]): void
  (e: 'drillThrough', payload: DrillThroughResult): void
  // View / config change events
  (e: 'viewModeChange', mode: DataGridViewMode): void
  (e: 'pivotConfigChange', config: PivotConfigType): void
  (e: 'chartConfigChange', config: ChartConfig): void
  (e: 'chartThemeChange', preset: import('@smallwebco/tinypivot-core').ChartThemePreset): void
}>()

const { showWatermark, canUsePivot, canUseCharts, canUseAIAnalyst, canUseXlsxExport, isDemo, licenseInfo } = useLicense()

// Drill-through state
const drillThroughResult = ref<DrillThroughResult | null>(null)
const showDrillThroughModal = ref(false)

// Check if AI Analyst should be shown (enabled in config + licensed)
const showAIAnalyst = computed(() =>
  props.aiAnalyst?.enabled && canUseAIAnalyst.value,
)

// Theme handling
const currentTheme = computed(() => {
  if (props.theme === 'auto') {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return props.theme
})

// Font size state
const currentFontSize = ref(props.fontSize)

// Global search state
const globalSearchTerm = ref('')
const showSearchInput = ref(false)

// Pagination state
const currentPage = ref(1)

// Column resize state
const resizingColumnId = ref<string | null>(null)
const resizeStartX = ref(0)
const resizeStartWidth = ref(0)

// Vertical resize state
const gridHeight = ref(props.initialHeight)
const rootRef = ref<HTMLDivElement | null>(null)
const filling = ref(props.fillHeight)
/** The height that reaches the container's bottom, measured when a drag starts; null when the container has no bottom of its own. */
let dragFill: number | null = null

watch(() => props.fillHeight, (value) => {
  filling.value = value
})

// While filling, follow the container's size.
function fitToContainer() {
  const geometry = rootRef.value && measureFill(rootRef.value)
  if (geometry)
    gridHeight.value = Math.max(props.minHeight, heightToFill(geometry))
}
watch([filling, rootRef], ([fill, root], _previous, onCleanup) => {
  if (!fill || !root?.parentElement || typeof ResizeObserver === 'undefined')
    return
  fitToContainer()
  const observer = new ResizeObserver(fitToContainer)
  observer.observe(root.parentElement)
  window.addEventListener('resize', fitToContainer)
  onCleanup(() => {
    observer.disconnect()
    window.removeEventListener('resize', fitToContainer)
  })
}, { immediate: true, flush: 'post' })

// The layout follows the grid's own width, not the window's, so a grid in a narrow column stacks too.
const isNarrow = ref(false)
watch(rootRef, (root, _previous, onCleanup) => {
  if (!root || typeof ResizeObserver === 'undefined')
    return
  const measure = () => {
    isNarrow.value = isNarrowGrid(root.clientWidth, isNarrow.value)
  }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(root)
  onCleanup(() => observer.disconnect())
}, { immediate: true, flush: 'post' })

const isResizingVertically = ref(false)
const verticalResizeStartY = ref(0)
const verticalResizeStartHeight = ref(0)

// Clipboard toast state
const showCopyToast = ref(false)
const copyToastMessage = ref('')
const fontSizeOptions = [
  { value: 'xs', label: 'S' },
  { value: 'sm', label: 'M' },
  { value: 'base', label: 'L' },
] as const

// AI Analyst component ref (for accessing loadFullData)
const aiAnalystRef = ref<InstanceType<typeof AIAnalyst> | null>(null)

// AI-loaded data (replaces current data when AI loads results)
// Must be defined before displayData and dataRef
const aiLoadedData = ref<Record<string, unknown>[] | null>(null)

// New data from the parent replaces whatever the AI Analyst loaded over the old data.
watch(() => props.data, () => {
  aiLoadedData.value = null
})

// Data to display - AI loaded data takes precedence
const displayData = computed(() => aiLoadedData.value || props.data)

// Grid composable - uses displayData which may be AI-loaded or original props.data
const dataRef = computed(() => displayData.value)
const {
  table,
  columnKeys,
  filteredRowCount,
  totalRowCount,
  getColumnStats,
  hasActiveFilter,
  setColumnFilter,
  getColumnFilterValues,
  clearAllFilters,
  toggleSort,
  getSortDirection,
  columnFilters,
  activeFilters,
  // Numeric range filters
  setNumericRangeFilter,
  getNumericRangeFilter,
  // Date range filters
  setDateRangeFilter,
  getDateRangeFilter,
} = useExcelGrid({ data: dataRef })

// Dashboard filters, each with what it is set to now
const filterBarFields = computed(() => {
  // Read so the bar follows every filter change.
  void columnFilters.value
  return (props.filterFields ?? [])
    .filter(field => columnKeys.value.includes(field))
    .map(field => ({
      field,
      summary: describeFilter({ values: getColumnFilterValues(field), numericRange: getNumericRangeFilter(field), dateRange: getDateRangeFilter(field) }, props.numberFormat),
    }))
})

// Filtered data for pivot table (respects column filters)
const filteredDataForPivot = computed(() => {
  const filteredRows = table.getFilteredRowModel().rows
  return filteredRows.map(row => row.original)
})

// Active filters info for display - use activeFilters from useExcelGrid
const activeFilterInfo = computed(() => {
  if (activeFilters.value.length === 0)
    return null
  return activeFilters.value.map((f) => {
    if (f.type === 'range' && f.range) {
      // Format range filter display
      const parts = []
      if (f.range.min !== null)
        parts.push(`≥ ${f.range.min}`)
      if (f.range.max !== null)
        parts.push(`≤ ${f.range.max}`)
      return {
        column: f.column,
        valueCount: 1,
        displayText: parts.join(' and '),
        isRange: true,
      }
    }
    if (f.type === 'dateRange' && f.dateRange) {
      // Format date range filter display
      const parts = []
      if (f.dateRange.min !== null)
        parts.push(`from ${coreFormatDate(f.dateRange.min, props.dateFormat)}`)
      if (f.dateRange.max !== null)
        parts.push(`to ${coreFormatDate(f.dateRange.max, props.dateFormat)}`)
      return {
        column: f.column,
        valueCount: 1,
        displayText: parts.join(' '),
        isRange: true,
      }
    }
    return {
      column: f.column,
      valueCount: f.values?.length || 0,
      values: f.values || [],
      isRange: false,
    }
  })
})

// Pivot table composable - uses filtered data
const {
  rowFields: pivotRowFields,
  columnFields: pivotColumnFields,
  valueFields: pivotValueFields,
  showRowTotals: pivotShowRowTotals,
  showColumnTotals: pivotShowColumnTotals,
  availableFields: pivotAvailableFields,
  isConfigured: pivotIsConfigured,
  pivotResult,
  addRowField,
  removeRowField,
  addColumnField,
  removeColumnField,
  addValueField,
  removeValueField,
  updateValueFieldAggregation,
  clearConfig: clearPivotConfig,
  autoSuggestConfig: _autoSuggestConfig,
  collapsedPaths: pivotCollapsedPaths,
  toggleCollapsedPath,
  fieldFilters: pivotFieldFilters,
  activeFieldFilters: pivotActiveFieldFilters,
  setFieldFilter: setPivotFieldFilter,
  applyConfig: applyPivotConfig,
} = usePivotTable(filteredDataForPivot, computed(() => props.enableDrillDown ?? true))

// Sync externally supplied pivotConfig (e.g. from AI/MCP tools)
watch(
  [() => props.pivotConfig, displayData],
  ([nextConfig]) => {
    if (nextConfig) {
      applyPivotConfig(nextConfig)
    }
  },
  { immediate: true, deep: true },
)

// Notify parent when pivot configuration changes
watch(
  [pivotRowFields, pivotColumnFields, pivotValueFields, pivotShowRowTotals, pivotShowColumnTotals, pivotFieldFilters],
  () => {
    emit('pivotConfigChange', {
      rowFields: pivotRowFields.value,
      columnFields: pivotColumnFields.value,
      valueFields: pivotValueFields.value,
      showRowTotals: pivotShowRowTotals.value,
      showColumnTotals: pivotShowColumnTotals.value,
      fieldFilters: pivotFieldFilters.value,
    })
  },
  { deep: true },
)

// Unique values per axis field — powers the axis filter UI in PivotConfig
function getPivotFieldValues(field: string): string[] {
  return getFieldUniqueValues(filteredDataForPivot.value, field)
}

// Filtered data based on global search
const searchFilteredData = computed(() => {
  if (!globalSearchTerm.value.trim() || !props.enableSearch) {
    return rows.value
  }
  const term = globalSearchTerm.value.toLowerCase().trim()
  return rows.value.filter((row) => {
    for (const col of columnKeys.value) {
      const value = row.original[col]
      if (value === null || value === undefined)
        continue
      if (String(value).toLowerCase().includes(term)) {
        return true
      }
    }
    return false
  })
})

// Paginated rows
const totalSearchedRows = computed(() => searchFilteredData.value.length)
const totalPages = computed(() => {
  if (!props.enablePagination)
    return 1
  return Math.max(1, Math.ceil(totalSearchedRows.value / props.pageSize))
})

const paginatedRows = computed(() => {
  if (!props.enablePagination)
    return searchFilteredData.value
  const start = (currentPage.value - 1) * props.pageSize
  const end = start + props.pageSize
  return searchFilteredData.value.slice(start, end)
})

const paginationStart = computed(() => {
  if (totalSearchedRows.value === 0)
    return 0
  return (currentPage.value - 1) * props.pageSize + 1
})

const paginationEnd = computed(() =>
  Math.min(currentPage.value * props.pageSize, totalSearchedRows.value),
)

function nextPage() {
  if (currentPage.value < totalPages.value)
    currentPage.value++
}

function prevPage() {
  if (currentPage.value > 1)
    currentPage.value--
}

// Reset to page 1 when filters or search changes
watch([columnFilters, globalSearchTerm], () => {
  currentPage.value = 1
})

// Export functionality
function handleExport() {
  if (viewMode.value === 'pivot') {
    handlePivotExport()
    return
  }

  const dataToExport = props.enableSearch && globalSearchTerm.value.trim()
    ? searchFilteredData.value.map(row => row.original)
    : rows.value.map(row => row.original)

  exportToCSV(dataToExport, columnKeys.value, {
    filename: props.exportFilename,
    includeHeaders: true,
  })

  emit('export', { rowCount: dataToExport.length, filename: props.exportFilename })
}

function handlePivotExport() {
  if (!pivotResult.value)
    return

  const pivotFilename = props.exportFilename.replace('.csv', '-pivot.csv')

  exportPivotToCSV(
    {
      headers: pivotResult.value.headers,
      rowHeaders: pivotResult.value.rowHeaders,
      data: pivotResult.value.data,
      rowTotals: pivotResult.value.rowTotals,
      columnTotals: pivotResult.value.columnTotals,
      grandTotal: pivotResult.value.grandTotal,
      showRowTotals: pivotShowRowTotals.value,
      showColumnTotals: pivotShowColumnTotals.value,
    },
    pivotRowFields.value,
    pivotColumnFields.value,
    pivotValueFields.value,
    { filename: pivotFilename },
  )

  const rowCount = pivotResult.value.rowHeaders.length
  emit('export', { rowCount, filename: pivotFilename })
}

async function handleExportXLSX() {
  if (viewMode.value === 'pivot') {
    await handlePivotExportXLSX()
    return
  }

  const dataToExport = props.enableSearch && globalSearchTerm.value.trim()
    ? searchFilteredData.value.map(row => row.original)
    : rows.value.map(row => row.original)

  const xlsxFilename = props.exportFilename.replace('.csv', '.xlsx')

  try {
    await exportToXLSX(dataToExport, columnKeys.value, { filename: xlsxFilename })
    emit('export', { rowCount: dataToExport.length, filename: xlsxFilename })
  }
  catch (err) {
    console.error('[TinyPivot] XLSX export failed:', err)
  }
}

async function handlePivotExportXLSX() {
  if (!pivotResult.value)
    return

  const xlsxFilename = props.exportFilename.replace('.csv', '-pivot.xlsx')

  try {
    await exportPivotToXLSX(
      {
        headers: pivotResult.value.headers,
        rowHeaders: pivotResult.value.rowHeaders,
        data: pivotResult.value.data,
        rowTotals: pivotResult.value.rowTotals,
        columnTotals: pivotResult.value.columnTotals,
        grandTotal: pivotResult.value.grandTotal,
        showRowTotals: pivotShowRowTotals.value,
        showColumnTotals: pivotShowColumnTotals.value,
      },
      pivotRowFields.value,
      pivotColumnFields.value,
      pivotValueFields.value,
      { filename: xlsxFilename },
      { rows: filteredDataForPivot.value, columns: columnKeys.value },
    )
    const rowCount = pivotResult.value.rowHeaders.length
    emit('export', { rowCount, filename: xlsxFilename })
  }
  catch (err) {
    console.error('[TinyPivot] XLSX pivot export failed:', err)
  }
}

// Column resize methods
function startColumnResize(columnId: string, event: MouseEvent) {
  if (!props.enableColumnResize)
    return
  event.preventDefault()
  event.stopPropagation()

  resizingColumnId.value = columnId
  resizeStartX.value = event.clientX
  resizeStartWidth.value = columnWidths.value[columnId] || MIN_COL_WIDTH

  document.addEventListener('mousemove', handleResizeMove)
  document.addEventListener('mouseup', handleResizeEnd)
}

function handleResizeMove(event: MouseEvent) {
  if (!resizingColumnId.value)
    return
  const diff = event.clientX - resizeStartX.value
  const newWidth = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, resizeStartWidth.value + diff))
  columnWidths.value = {
    ...columnWidths.value,
    [resizingColumnId.value]: newWidth,
  }
}

function handleResizeEnd() {
  resizingColumnId.value = null
  document.removeEventListener('mousemove', handleResizeMove)
  document.removeEventListener('mouseup', handleResizeEnd)
}

// Vertical resize methods
function startVerticalResize(event: MouseEvent) {
  if (!props.enableVerticalResize)
    return
  event.preventDefault()

  isResizingVertically.value = true
  verticalResizeStartY.value = event.clientY
  verticalResizeStartHeight.value = gridHeight.value
  const geometry = rootRef.value && measureFill(rootRef.value)
  const fill = geometry ? heightToFill(geometry) : null
  // A container that just wraps the grid has no bottom of its own to snap to.
  dragFill = fill !== null && Math.abs(fill - gridHeight.value) > 1 ? Math.max(props.minHeight, fill) : null

  document.addEventListener('mousemove', handleVerticalResizeMove)
  document.addEventListener('mouseup', handleVerticalResizeEnd)
}

function handleVerticalResizeMove(event: MouseEvent) {
  if (!isResizingVertically.value)
    return
  const diff = event.clientY - verticalResizeStartY.value
  const dragged = Math.max(
    props.minHeight,
    Math.min(props.maxHeight, verticalResizeStartHeight.value + diff),
  )
  const { height, filled } = dragFill === null ? { height: dragged, filled: false } : snapToFill(dragged, dragFill)
  gridHeight.value = height
  filling.value = filled
}

function handleVerticalResizeEnd() {
  isResizingVertically.value = false
  document.removeEventListener('mousemove', handleVerticalResizeMove)
  document.removeEventListener('mouseup', handleVerticalResizeEnd)
}

// Clipboard methods
function copySelectionToClipboard() {
  if (!selectionBounds.value || !props.enableClipboard)
    return

  const text = formatSelectionForClipboard(
    rows.value.map(r => r.original),
    columnKeys.value,
    selectionBounds.value,
  )

  copyToClipboard(
    text,
    () => {
      const cellCount
        = (selectionBounds.value!.maxRow - selectionBounds.value!.minRow + 1)
          * (selectionBounds.value!.maxCol - selectionBounds.value!.minCol + 1)
      copyToastMessage.value = `Copied ${cellCount} cell${cellCount > 1 ? 's' : ''}`
      showCopyToast.value = true
      setTimeout(() => { showCopyToast.value = false }, 2000)
      emit('copy', { text, cellCount })
    },
    (err) => {
      copyToastMessage.value = 'Copy failed'
      showCopyToast.value = true
      setTimeout(() => { showCopyToast.value = false }, 2000)
      console.error('Copy failed:', err)
    },
  )
}

// View mode
const viewMode = ref<DataGridViewMode>(props.viewMode ?? 'grid')

watch(() => props.viewMode, (next) => {
  if (next !== undefined) {
    viewMode.value = next
  }
})

watch(viewMode, (next) => {
  emit('viewModeChange', next)
})

function handleAIDataLoaded(payload: AIDataLoadedEvent) {
  aiLoadedData.value = payload.data
  // Don't auto-switch to grid - let user decide when to view results
  emit('aiDataLoaded', payload)
}

// Track if we're showing AI-shaped data (filtered/aggregated by AI queries)
const isShowingAIData = computed(() => aiLoadedData.value !== null)

// Loading state for full data reset
const isLoadingFullData = ref(false)

// Reset to full original dataset
// If AI Analyst is enabled and has a selected data source, load full data from that source
// Otherwise, just clear the AI loaded data to show original props.data
async function resetToFullData() {
  // If we have AI Analyst with a selected data source, load full data from it
  if (aiAnalystRef.value?.selectedDataSource) {
    isLoadingFullData.value = true
    try {
      const fullData = await aiAnalystRef.value.loadFullData()
      if (fullData && fullData.length > 0) {
        aiLoadedData.value = fullData
      }
      else {
        // Fall back to props.data if loading fails
        aiLoadedData.value = null
      }
    }
    catch (err) {
      console.warn('Failed to load full data:', err)
      aiLoadedData.value = null
    }
    finally {
      isLoadingFullData.value = false
    }
  }
  else {
    // No AI Analyst or no selected data source - just clear filters by resetting to props.data
    aiLoadedData.value = null
  }
  // Also clear any grid filters
  clearAllFilters()
}

function handleAIConversationUpdate(payload: AIConversationUpdateEvent) {
  emit('aiConversationUpdate', payload)
}

function handleAIQueryExecuted(payload: AIQueryExecutedEvent) {
  emit('aiQueryExecuted', payload)
}

function handleAIError(payload: AIErrorEvent) {
  emit('aiError', payload)
}

function handleAIViewResults(payload: { data: Record<string, unknown>[], query: string }) {
  aiLoadedData.value = payload.data
  viewMode.value = 'grid' // Switch to grid to show the results
}
const chartConfig = ref<ChartConfig | null>(null)

function handleChartConfigChange(config: ChartConfig) {
  chartConfig.value = config
  emit('chartConfigChange', config)
}
const showPivotConfig = ref(true)
// Stacked, the field list would push a finished pivot out of view, so it starts closed. A host that
// drives the view itself (as Studio does, with its own Customize button) keeps it open.
watch(isNarrow, (narrow) => {
  if (narrow && pivotIsConfigured.value && props.viewMode === undefined)
    showPivotConfig.value = false
})
const draggingField = ref<string | null>(null)

// Calculated fields state (persisted to localStorage)
const calculatedFields = ref<CalculatedField[]>(loadCalculatedFields())

function handleAddCalculatedField(field: CalculatedField) {
  // Generate ID if not present
  if (!field.id) {
    field.id = `calc_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
  }
  calculatedFields.value = [...calculatedFields.value, field]
  saveCalculatedFields(calculatedFields.value)
}

function handleRemoveCalculatedField(id: string) {
  calculatedFields.value = calculatedFields.value.filter(f => f.id !== id)
  saveCalculatedFields(calculatedFields.value)
  // Also remove from valueFields if it was assigned
  const calcFieldKey = `calc:${id}`
  const existing = pivotValueFields.value.find(v => v.field === calcFieldKey)
  if (existing) {
    removeValueField(calcFieldKey, existing.aggregation)
  }
}

function handleUpdateCalculatedField(field: CalculatedField) {
  calculatedFields.value = calculatedFields.value.map(f => f.id === field.id ? field : f)
  saveCalculatedFields(calculatedFields.value)
}

function handlePivotDragStart(field: string) {
  draggingField.value = field
}

function handlePivotDragEnd() {
  draggingField.value = null
}

function reorderRowFields(fields: string[]) {
  pivotRowFields.value = fields
}

function reorderColumnFields(fields: string[]) {
  pivotColumnFields.value = fields
}

function handleToggleCollapse(key: string, altKey: boolean) {
  toggleCollapsedPath(key, altKey, pivotRowFields.value, pivotResult.value)
  emit('collapseChange', Array.from(pivotCollapsedPaths.value))
}

function handleDrillThroughCell(payload: { rowPath: string[], columnPath: string[], valueFieldIndex: number }) {
  if (!props.enableDrillThrough)
    return

  if (!canUseDrillThrough(licenseInfo.value)) {
    console.warn('[TinyPivot] "Drill-through" requires a Pro license. Visit https://tiny-pivot.com/pricing?product=ui to upgrade.')
    return
  }

  const pivotConfig = {
    rowFields: pivotRowFields.value,
    columnFields: pivotColumnFields.value,
    valueFields: pivotValueFields.value,
    showRowTotals: pivotShowRowTotals.value,
    showColumnTotals: pivotShowColumnTotals.value,
    fieldFilters: pivotActiveFieldFilters.value,
  }

  const result = getDrillThroughRows(
    filteredDataForPivot.value,
    pivotConfig,
    payload.rowPath,
    payload.columnPath,
    payload.valueFieldIndex,
  )

  drillThroughResult.value = result
  showDrillThroughModal.value = true
  emit('drillThrough', result)
}

// Container refs
const tableContainerRef = ref<HTMLDivElement>()
const tableBodyRef = ref<HTMLDivElement>()

// Rows
const rows = computed(() => table.getRowModel().rows)

// Column filter dropdown state
const activeFilterColumn = ref<string | null>(null)
const filterDropdownPosition = ref({ top: 0, left: 0, maxHeight: 400 })

// Column widths
const columnWidths = ref<Record<string, number>>({})
const MIN_COL_WIDTH = 120
const MAX_COL_WIDTH = 350

function calculateColumnWidths() {
  // Skip during SSR (no document available)
  if (typeof document === 'undefined')
    return

  if (displayData.value.length === 0)
    return

  const widths: Record<string, number> = {}
  const sampleSize = Math.min(100, displayData.value.length)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  ctx.font = '13px system-ui, -apple-system, sans-serif'

  for (const key of columnKeys.value) {
    let maxWidth = ctx.measureText(key).width + 56

    for (let i = 0; i < sampleSize; i++) {
      const value = displayData.value[i][key]
      const text = value === null || value === undefined ? '' : String(value)
      const width = ctx.measureText(text).width + 28
      maxWidth = Math.max(maxWidth, width)
    }

    widths[key] = Math.min(Math.max(maxWidth, MIN_COL_WIDTH), MAX_COL_WIDTH)
  }

  columnWidths.value = widths
}

function openFilterDropdown(columnId: string, event: MouseEvent) {
  event.stopPropagation()
  const target = event.currentTarget as HTMLElement
  const headerCell = target.closest('.vpg-header-cell') as HTMLElement
  const rect = headerCell?.getBoundingClientRect() || target.getBoundingClientRect()

  const dropdownWidth = 280
  const padding = 12

  let left = rect.left
  if (left + dropdownWidth > window.innerWidth - padding) {
    left = window.innerWidth - dropdownWidth - padding
  }
  left = Math.max(padding, left)

  const spaceBelow = window.innerHeight - rect.bottom - padding
  const spaceAbove = rect.top - padding

  let top: number
  let maxHeight: number

  if (spaceBelow >= 300 || spaceBelow >= spaceAbove) {
    top = rect.bottom + 4
    maxHeight = Math.min(400, spaceBelow - 4)
  }
  else {
    maxHeight = Math.min(400, spaceAbove - 4)
    top = rect.top - maxHeight - 4
  }

  filterDropdownPosition.value = { top, left, maxHeight }
  activeFilterColumn.value = columnId
}

function closeFilterDropdown() {
  activeFilterColumn.value = null
}

function handleFilter(columnId: string, values: string[]) {
  setColumnFilter(columnId, values)
}

function handleRangeFilter(columnId: string, range: import('@smallwebco/tinypivot-core').NumericRange | null) {
  setNumericRangeFilter(columnId, range)
}

function handleDateRangeFilter(columnId: string, range: import('@smallwebco/tinypivot-core').DateRange | null) {
  setDateRangeFilter(columnId, range)
}

function handleSort(columnId: string, direction: 'asc' | 'desc' | null) {
  if (direction === null) {
    const current = getSortDirection(columnId)
    if (current) {
      toggleSort(columnId)
      if (getSortDirection(columnId)) {
        toggleSort(columnId)
      }
    }
  }
  else {
    const current = getSortDirection(columnId)
    if (current === null) {
      toggleSort(columnId)
      if (direction === 'desc' && getSortDirection(columnId) === 'asc') {
        toggleSort(columnId)
      }
    }
    else if (current !== direction) {
      toggleSort(columnId)
    }
  }
}

const activeFilterCount = computed(() => columnFilters.value.length)

// Selection state
const selectedCell = ref<{ row: number, col: number } | null>(null)
const selectionStart = ref<{ row: number, col: number } | null>(null)
const selectionEnd = ref<{ row: number, col: number } | null>(null)
const isSelecting = ref(false)

function selectColumn(colIndex: number) {
  const maxRow = rows.value.length - 1
  if (maxRow < 0)
    return

  selectionStart.value = { row: 0, col: colIndex }
  selectionEnd.value = { row: maxRow, col: colIndex }
  selectedCell.value = { row: 0, col: colIndex }
}

function handleHeaderClick(colIndex: number, event: MouseEvent) {
  const target = event.target as HTMLElement
  if (target.closest('.vpg-dropdown-arrow')) {
    const colId = columnKeys.value[colIndex]
    openFilterDropdown(colId, event)
  }
  else {
    selectColumn(colIndex)
  }
}

const selectionBounds = computed(() => (selectionStart.value && selectionEnd.value ? boundsBetween(selectionStart.value, selectionEnd.value) : null))

/** Selection classes for a cell: the range, or the single selected cell, outlined once. */
function cellSelectionClass(rowIndex: number, colIndex: number): string {
  return selectionCellClass(selectionBounds.value ?? boundsBetween(selectedCell.value, selectedCell.value), rowIndex, colIndex)
}

const selectionStats = computed(() => {
  if (!selectionBounds.value)
    return null
  const { minRow, maxRow, minCol, maxCol } = selectionBounds.value

  const values: number[] = []
  let count = 0

  for (let r = minRow; r <= maxRow; r++) {
    const row = rows.value[r]
    if (!row)
      continue

    for (let c = minCol; c <= maxCol; c++) {
      const colId = columnKeys.value[c]
      if (!colId)
        continue

      const value = row.original[colId]
      count++

      if (value !== null && value !== undefined && value !== '') {
        const num = typeof value === 'number' ? value : Number.parseFloat(String(value))
        if (!Number.isNaN(num)) {
          values.push(num)
        }
      }
    }
  }

  if (values.length === 0)
    return { count, sum: null, avg: null, numericCount: 0 }

  const sum = values.reduce((a, b) => a + b, 0)
  const avg = sum / values.length

  return { count, sum, avg, numericCount: values.length }
})

function formatStatValue(value: number | null): string {
  if (value === null)
    return '-'
  return coreFormatNumber(value, props.numberFormat)
}

function handleKeydown(event: KeyboardEvent) {
  // Handle Ctrl+C / Cmd+C for clipboard
  if ((event.ctrlKey || event.metaKey) && event.key === 'c' && selectionBounds.value) {
    event.preventDefault()
    copySelectionToClipboard()
    return
  }

  // Handle Ctrl+F / Cmd+F for search
  if ((event.ctrlKey || event.metaKey) && event.key === 'f' && props.enableSearch) {
    event.preventDefault()
    showSearchInput.value = true
    nextTick(() => {
      const input = document.querySelector('.vpg-search-input') as HTMLInputElement
      input?.focus()
    })
    return
  }

  if (!selectedCell.value)
    return
  if (activeFilterColumn.value)
    return

  const { row, col } = selectedCell.value
  const displayRows = paginatedRows.value
  const maxRow = displayRows.length - 1
  const maxCol = columnKeys.value.length - 1

  function updateSelection(newRow: number, newCol: number) {
    if (event.shiftKey) {
      if (!selectionStart.value) {
        selectionStart.value = { row, col }
      }
      selectionEnd.value = { row: newRow, col: newCol }
    }
    else {
      selectionStart.value = { row: newRow, col: newCol }
      selectionEnd.value = { row: newRow, col: newCol }
    }
    selectedCell.value = { row: newRow, col: newCol }
    scrollCellIntoView(newRow, newCol)
  }

  switch (event.key) {
    case 'ArrowUp':
      event.preventDefault()
      if (row > 0)
        updateSelection(row - 1, col)
      break
    case 'ArrowDown':
      event.preventDefault()
      if (row < maxRow)
        updateSelection(row + 1, col)
      break
    case 'ArrowLeft':
      event.preventDefault()
      if (col > 0)
        updateSelection(row, col - 1)
      break
    case 'ArrowRight':
      event.preventDefault()
      if (col < maxCol)
        updateSelection(row, col + 1)
      break
    case 'Escape':
      selectedCell.value = null
      selectionStart.value = null
      selectionEnd.value = null
      showSearchInput.value = false
      globalSearchTerm.value = ''
      break
  }
}

function scrollCellIntoView(rowIndex: number, colIndex: number) {
  nextTick(() => {
    const cell = tableBodyRef.value?.querySelector(
      `[data-row="${rowIndex}"][data-col="${colIndex}"]`,
    )
    cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}

function handleMouseDown(rowIndex: number, colIndex: number, event: MouseEvent) {
  event.preventDefault()

  if (event.shiftKey && selectedCell.value) {
    selectionEnd.value = { row: rowIndex, col: colIndex }
  }
  else {
    selectedCell.value = { row: rowIndex, col: colIndex }
    selectionStart.value = { row: rowIndex, col: colIndex }
    selectionEnd.value = { row: rowIndex, col: colIndex }
    isSelecting.value = true
  }

  // Emit event
  const row = rows.value[rowIndex]
  if (row) {
    const colId = columnKeys.value[colIndex]
    emit('cellClick', {
      row: rowIndex,
      col: colIndex,
      value: row.original[colId],
      rowData: row.original,
    })
  }
}

function handleMouseEnter(rowIndex: number, colIndex: number) {
  if (isSelecting.value) {
    selectionEnd.value = { row: rowIndex, col: colIndex }
  }
}

function handleMouseUp() {
  isSelecting.value = false
}

// Format cell value
const noFormatPatterns = /^(?:.*_)?(?:id|code|year|month|quarter|day|week|date|zip|phone|fax|ssn|ein|npi|ndc|gpi|hcpcs|icd|cpt|rx|bin|pcn|group|member|claim|rx_number|script|fill)(?:_.*)?$/i

function shouldFormatNumber(columnId: string): boolean {
  return !noFormatPatterns.test(columnId)
}

function formatCellValue(value: unknown, columnId: string): string {
  if (value === null || value === undefined)
    return ''
  if (value === '')
    return ''

  const stats = getColumnStats(columnId)

  if (stats.type === 'date') {
    return coreFormatDate(value, props.dateFormat)
  }

  if (stats.type === 'number') {
    const num = typeof value === 'number' ? value : Number.parseFloat(String(value))
    if (Number.isNaN(num))
      return String(value)

    if (shouldFormatNumber(columnId) && Math.abs(num) >= 1000) {
      return coreFormatNumber(num, props.numberFormat)
    }

    if (Number.isInteger(num)) {
      return String(num)
    }
    return coreFormatNumber(num, props.numberFormat, { maximumFractionDigits: 4 })
  }

  return String(value)
}

function handleTableScroll() {
  if (activeFilterColumn.value) {
    closeFilterDropdown()
  }
}

function handleWindowScroll(event: Event) {
  if (activeFilterColumn.value) {
    const target = event.target as HTMLElement
    if (target && target.closest?.('.vpg-filter-portal')) {
      return
    }
    closeFilterDropdown()
  }
}

// Initialize
onMounted(() => {
  calculateColumnWidths()
  document.addEventListener('keydown', handleKeydown)
  document.addEventListener('mouseup', handleMouseUp)

  nextTick(() => {
    tableContainerRef.value?.addEventListener('scroll', handleTableScroll, { passive: true })
  })

  window.addEventListener('scroll', handleWindowScroll, { passive: true, capture: true })
})

onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('mouseup', handleMouseUp)
  tableContainerRef.value?.removeEventListener('scroll', handleTableScroll)
  window.removeEventListener('scroll', handleWindowScroll, { capture: true })
})

// Watch both props.data and aiLoadedData for recalculating column widths
watch([() => props.data, aiLoadedData], () => {
  nextTick(calculateColumnWidths)
}, { immediate: true })

const totalTableWidth = computed(() => {
  return columnKeys.value.reduce((sum, key) => sum + (columnWidths.value[key] || MIN_COL_WIDTH), 0)
})

function handleContainerClick(event: MouseEvent) {
  if (activeFilterColumn.value) {
    const target = event.target as HTMLElement
    if (!target.closest('.vpg-filter-portal')) {
      closeFilterDropdown()
    }
  }
}
</script>

<template>
  <div
    ref="rootRef"
    class="vpg-data-grid"
    :class="[
      `vpg-font-${currentFontSize}`,
      `vpg-theme-${currentTheme}`,
      { 'vpg-striped': stripedRows },
      { 'vpg-narrow': isNarrow },
      { 'vpg-resizing': resizingColumnId },
      { 'vpg-resizing-vertical': isResizingVertically },
    ]"
    :style="{ height: `${gridHeight}px` }"
    @click="handleContainerClick"
  >
    <!-- Copy Toast -->
    <Transition name="vpg-toast">
      <div v-if="showCopyToast" class="vpg-toast">
        <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
        </svg>
        {{ copyToastMessage }}
      </div>
    </Transition>

    <!-- Toolbar -->
    <div class="vpg-toolbar">
      <div class="vpg-toolbar-left">
        <!-- View mode toggle -->
        <div v-if="showPivot" class="vpg-view-toggle">
          <!-- AI Analyst button (first, only if enabled) -->
          <button
            v-if="showAIAnalyst"
            class="vpg-view-btn vpg-ai-btn"
            :class="{ active: viewMode === 'ai' }"
            @click="viewMode = 'ai'"
          >
            <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7h1a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2z" />
            </svg>
            AI Analyst
          </button>
          <button
            v-else-if="aiAnalyst?.enabled && !canUseAIAnalyst"
            class="vpg-view-btn vpg-ai-btn vpg-pro-feature"
            title="AI Analyst (Pro feature)"
            @click.prevent
          >
            <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7h1a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2z" />
            </svg>
            AI Analyst
            <span class="vpg-pro-badge">Pro</span>
          </button>
          <button
            class="vpg-view-btn"
            :class="{ active: viewMode === 'grid' }"
            @click="viewMode = 'grid'"
          >
            <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            Grid
          </button>
          <button
            class="vpg-view-btn vpg-pivot-btn"
            :class="{ active: viewMode === 'pivot' }"
            @click="viewMode = 'pivot'"
          >
            <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z" />
            </svg>
            Pivot
          </button>
          <button
            class="vpg-view-btn vpg-chart-btn"
            :class="{ 'active': viewMode === 'chart', 'vpg-pro-feature': !canUseCharts }"
            :title="canUseCharts ? 'Chart Builder' : 'Chart Builder (Pro feature)'"
            @click="canUseCharts ? viewMode = 'chart' : null"
          >
            <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
            Chart
            <span v-if="!canUseCharts" class="vpg-pro-badge">Pro</span>
          </button>
        </div>

        <!-- Grid mode controls -->
        <template v-if="viewMode === 'grid'">
          <!-- Search input -->
          <div v-if="enableSearch" class="vpg-search-container">
            <button
              v-if="!showSearchInput"
              class="vpg-icon-btn"
              title="Search (Ctrl+F)"
              @click="showSearchInput = true"
            >
              <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            </button>
            <div v-else class="vpg-search-box">
              <svg class="vpg-search-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                v-model="globalSearchTerm"
                type="text"
                class="vpg-search-input"
                placeholder="Search all columns..."
                @keydown.escape="showSearchInput = false; globalSearchTerm = ''"
              >
              <button
                v-if="globalSearchTerm"
                class="vpg-search-clear"
                @click="globalSearchTerm = ''"
              >
                <svg class="vpg-icon-xs" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          <div class="vpg-font-size-control">
            <span class="vpg-label">Size:</span>
            <div class="vpg-font-size-toggle">
              <button
                v-for="opt in fontSizeOptions"
                :key="opt.value"
                class="vpg-font-size-btn"
                :class="{ active: currentFontSize === opt.value }"
                @click="currentFontSize = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div v-if="activeFilterCount > 0" class="vpg-filter-info">
            <svg class="vpg-icon" fill="currentColor" viewBox="0 0 20 20">
              <path fill-rule="evenodd" d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z" clip-rule="evenodd" />
            </svg>
            <span>{{ activeFilterCount }} filter{{ activeFilterCount > 1 ? 's' : '' }}</span>
          </div>

          <!-- Reset to full data button (when showing AI-filtered results) -->
          <button
            v-if="isShowingAIData"
            class="vpg-reset-data-btn"
            :class="{ 'vpg-loading-btn': isLoadingFullData }"
            :disabled="isLoadingFullData"
            title="Reset to full dataset"
            @click="resetToFullData"
          >
            <svg v-if="isLoadingFullData" class="vpg-icon vpg-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <svg v-else class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span>{{ isLoadingFullData ? 'Loading...' : 'Full Data' }}</span>
          </button>

          <div v-if="globalSearchTerm" class="vpg-search-info">
            <span>{{ totalSearchedRows }} match{{ totalSearchedRows !== 1 ? 'es' : '' }}</span>
          </div>
        </template>

        <!-- Pivot mode controls -->
        <template v-if="viewMode === 'pivot' && canUsePivot">
          <button
            class="vpg-config-toggle"
            :class="{ active: showPivotConfig }"
            @click="showPivotConfig = !showPivotConfig"
          >
            <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
            </svg>
            {{ showPivotConfig ? 'Hide' : 'Show' }} Config
          </button>

          <div v-if="pivotIsConfigured" class="vpg-pivot-status">
            <svg class="vpg-icon" fill="currentColor" viewBox="0 0 20 20">
              <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd" />
            </svg>
            <span>Pivot configured</span>
          </div>
        </template>
      </div>

      <div class="vpg-toolbar-right">
        <button v-if="viewMode === 'grid' && activeFilterCount > 0" class="vpg-clear-filters" @click="clearAllFilters">
          <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
          Clear Filters
        </button>

        <!-- Copy button -->
        <button
          v-if="enableClipboard && selectionBounds && viewMode === 'grid'"
          class="vpg-icon-btn"
          title="Copy selection (Ctrl+C)"
          @click="copySelectionToClipboard"
        >
          <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        </button>

        <!-- Export dropdown menu -->
        <ExportMenu
          v-if="enableExport && viewMode === 'grid'"
          :formats="[
            { key: 'csv', label: 'CSV' },
            { key: 'xlsx', label: 'Excel (.xlsx)', disabled: !canUseXlsxExport, badge: !canUseXlsxExport ? 'Pro' : undefined },
          ]"
          @select="(key) => key === 'csv' ? handleExport() : handleExportXLSX()"
        />
        <ExportMenu
          v-if="enableExport && viewMode === 'pivot' && pivotIsConfigured"
          :formats="[
            { key: 'csv', label: 'CSV' },
            { key: 'xlsx', label: 'Excel (.xlsx)', disabled: !canUseXlsxExport, badge: !canUseXlsxExport ? 'Pro' : undefined },
          ]"
          @select="(key) => key === 'csv' ? handlePivotExport() : handlePivotExportXLSX()"
        />
      </div>
    </div>

    <FilterBar
      v-if="filterBarFields.length > 0 && viewMode !== 'ai'"
      :fields="filterBarFields"
      :filtered-row-count="filteredRowCount"
      :total-row-count="totalRowCount"
      @open="openFilterDropdown"
      @clear="clearAllFilters"
    />

    <!-- AI Analyst View - use v-show to preserve state when switching tabs -->
    <div v-if="showAIAnalyst && aiAnalyst" v-show="viewMode === 'ai'" class="vpg-ai-view">
      <AIAnalyst
        ref="aiAnalystRef"
        :config="aiAnalyst"
        :theme="currentTheme"
        @data-loaded="handleAIDataLoaded"
        @conversation-update="handleAIConversationUpdate"
        @query-executed="handleAIQueryExecuted"
        @error="handleAIError"
        @view-results="handleAIViewResults"
      />
    </div>

    <!-- Grid View -->
    <template v-if="viewMode === 'grid'">
      <div ref="tableContainerRef" class="vpg-grid-container" tabindex="0">
        <div v-if="loading" class="vpg-loading">
          <div class="vpg-spinner" />
          <span>Loading data...</span>
        </div>

        <div v-else-if="displayData.length === 0" class="vpg-empty">
          <div class="vpg-empty-icon">
            <svg class="vpg-icon-lg" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </div>
          <span>No data available</span>
        </div>

        <div v-else-if="filteredRowCount === 0" class="vpg-empty">
          <div class="vpg-empty-icon vpg-warning">
            <svg class="vpg-icon-lg" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z" />
            </svg>
          </div>
          <span>No matching records</span>
          <button class="vpg-clear-link" @click="clearAllFilters">
            Clear all filters
          </button>
        </div>

        <div v-else class="vpg-table-wrapper">
          <table class="vpg-table" :style="{ minWidth: `${totalTableWidth}px` }">
            <thead>
              <tr>
                <th
                  v-for="(colId, colIndex) in columnKeys"
                  :key="colId"
                  class="vpg-header-cell"
                  :class="{
                    'vpg-has-filter': hasActiveFilter(colId),
                    'vpg-is-sorted': getSortDirection(colId) !== null,
                    'vpg-is-active': activeFilterColumn === colId,
                    'vpg-is-number': getColumnStats(colId).type === 'number',
                  }"
                  :style="{ width: `${columnWidths[colId] || MIN_COL_WIDTH}px`, minWidth: `${columnWidths[colId] || MIN_COL_WIDTH}px` }"
                  @click="handleHeaderClick(colIndex, $event)"
                >
                  <div class="vpg-header-content">
                    <span class="vpg-header-text">{{ colId }}</span>
                    <div class="vpg-header-icons">
                      <span v-if="getSortDirection(colId)" class="vpg-sort-indicator">
                        <svg v-if="getSortDirection(colId) === 'asc'" class="vpg-icon-sm" fill="currentColor" viewBox="0 0 20 20">
                          <path fill-rule="evenodd" d="M14.707 12.707a1 1 0 01-1.414 0L10 9.414l-3.293 3.293a1 1 0 01-1.414-1.414l4-4a1 1 0 011.414 0l4 4a1 1 0 010 1.414z" clip-rule="evenodd" />
                        </svg>
                        <svg v-else class="vpg-icon-sm" fill="currentColor" viewBox="0 0 20 20">
                          <path fill-rule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clip-rule="evenodd" />
                        </svg>
                      </span>
                      <span v-if="hasActiveFilter(colId)" class="vpg-filter-indicator">
                        <svg class="vpg-icon-xs" fill="currentColor" viewBox="0 0 20 20">
                          <path fill-rule="evenodd" d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z" clip-rule="evenodd" />
                        </svg>
                      </span>
                      <span class="vpg-dropdown-arrow" title="Filter & Sort">
                        <svg class="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
                        </svg>
                      </span>
                    </div>
                  </div>
                  <!-- Column resize handle -->
                  <div
                    v-if="enableColumnResize"
                    class="vpg-resize-handle"
                    @mousedown="startColumnResize(colId, $event)"
                  />
                </th>
              </tr>
            </thead>

            <tbody ref="tableBodyRef">
              <tr
                v-for="(row, rowIndex) in paginatedRows"
                :key="row.id"
                class="vpg-row"
              >
                <td
                  v-for="(colId, colIndex) in columnKeys"
                  :key="colId"
                  class="vpg-cell"
                  :class="[
                    cellSelectionClass(rowIndex, colIndex),
                    { 'vpg-is-number': getColumnStats(colId).type === 'number' },
                  ]"
                  :data-row="rowIndex"
                  :data-col="colIndex"
                  :style="{ width: `${columnWidths[colId] || MIN_COL_WIDTH}px`, minWidth: `${columnWidths[colId] || MIN_COL_WIDTH}px` }"
                  @mousedown="handleMouseDown(rowIndex, colIndex, $event)"
                  @mouseenter="handleMouseEnter(rowIndex, colIndex)"
                >
                  {{ formatCellValue(row.original[colId], colId) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- Pivot View -->
    <template v-else-if="viewMode === 'pivot'">
      <div class="vpg-pivot-container">
        <div v-if="showPivotConfig && canUsePivot" class="vpg-pivot-config-panel">
          <PivotConfig
            :available-fields="pivotAvailableFields"
            :row-fields="pivotRowFields"
            :column-fields="pivotColumnFields"
            :value-fields="pivotValueFields"
            :show-row-totals="pivotShowRowTotals"
            :show-column-totals="pivotShowColumnTotals"
            :calculated-fields="calculatedFields"
            :theme="currentTheme"
            :field-filters="pivotFieldFilters"
            :get-field-values="getPivotFieldValues"
            @update-field-filter="setPivotFieldFilter"
            @update:show-row-totals="pivotShowRowTotals = $event"
            @update:show-column-totals="pivotShowColumnTotals = $event"
            @clear-config="clearPivotConfig"
            @drag-start="handlePivotDragStart"
            @drag-end="handlePivotDragEnd"
            @update-aggregation="updateValueFieldAggregation"
            @add-row-field="addRowField"
            @remove-row-field="removeRowField"
            @add-column-field="addColumnField"
            @remove-column-field="removeColumnField"
            @add-value-field="addValueField"
            @remove-value-field="removeValueField"
            @add-calculated-field="handleAddCalculatedField"
            @remove-calculated-field="handleRemoveCalculatedField"
            @update-calculated-field="handleUpdateCalculatedField"
          />
        </div>

        <div class="vpg-pivot-main" :class="{ 'vpg-full-width': !showPivotConfig }">
          <PivotSkeleton
            :row-fields="pivotRowFields"
            :column-fields="pivotColumnFields"
            :value-fields="pivotValueFields"
            :calculated-fields="calculatedFields"
            :is-configured="pivotIsConfigured"
            :dragging-field="draggingField"
            :pivot-result="pivotResult"
            :has-active-field-filters="Object.keys(pivotFieldFilters).length > 0"
            :font-size="currentFontSize"
            :active-filters="activeFilterInfo"
            :total-row-count="totalRowCount"
            :filtered-row-count="filteredRowCount"
            :theme="currentTheme"
            :enable-drill-down="enableDrillDown"
            :enable-drill-through="enableDrillThrough"
            :pivot-layout="pivotLayout"
            @add-row-field="addRowField"
            @remove-row-field="removeRowField"
            @add-column-field="addColumnField"
            @remove-column-field="removeColumnField"
            @add-value-field="addValueField"
            @remove-value-field="removeValueField"
            @update-aggregation="updateValueFieldAggregation"
            @reorder-row-fields="reorderRowFields"
            @reorder-column-fields="reorderColumnFields"
            @toggle-collapse="(key, altKey) => handleToggleCollapse(key, altKey)"
            @drill-through-cell="(payload) => handleDrillThroughCell(payload)"
          />

          <DrillThroughModal
            :show="showDrillThroughModal"
            :result="drillThroughResult"
            :row-fields="pivotRowFields"
            :column-fields="pivotColumnFields"
            :value-fields="pivotValueFields"
            :theme="currentTheme"
            @close="showDrillThroughModal = false"
          />
        </div>
      </div>
    </template>

    <!-- Chart View -->
    <template v-else-if="viewMode === 'chart'">
      <div class="vpg-chart-view">
        <!-- Filter indicator for chart -->
        <div v-if="activeFilterInfo && activeFilterInfo.length > 0 && filterBarFields.length === 0" class="vpg-chart-filter-bar">
          <svg class="vpg-icon" fill="currentColor" viewBox="0 0 20 20">
            <path fill-rule="evenodd" d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z" clip-rule="evenodd" />
          </svg>
          <span>Chart showing {{ filteredRowCount.toLocaleString() }} of {{ totalRowCount.toLocaleString() }} records</span>
          <button class="vpg-chart-clear-filters" @click="clearAllFilters">
            Clear filters
          </button>
        </div>
        <ChartBuilder
          :data="filteredDataForPivot"
          :theme="currentTheme"
          :chart-theme="props.chartTheme"
          :field-role-overrides="props.fieldRoleOverrides"
          :initial-config="props.chartConfig"
          @config-change="handleChartConfigChange"
          @chart-theme-change="(preset) => emit('chartThemeChange', preset)"
        />
      </div>
    </template>

    <!-- Footer -->
    <div class="vpg-footer">
      <div class="vpg-footer-left">
        <template v-if="viewMode === 'grid'">
          <template v-if="enablePagination">
            <span>{{ paginationStart.toLocaleString() }}-{{ paginationEnd.toLocaleString() }}</span>
            <span class="vpg-separator">of</span>
            <span>{{ totalSearchedRows.toLocaleString() }}</span>
            <span v-if="totalSearchedRows !== totalRowCount" class="vpg-filtered-note">
              ({{ totalRowCount.toLocaleString() }} total)
            </span>
          </template>
          <template v-else-if="filteredRowCount === totalRowCount && totalSearchedRows === totalRowCount">
            <span>{{ totalRowCount.toLocaleString() }} records</span>
          </template>
          <template v-else>
            <span class="vpg-filtered-count">{{ totalSearchedRows.toLocaleString() }}</span>
            <span class="vpg-separator">of</span>
            <span>{{ totalRowCount.toLocaleString() }}</span>
            <span class="vpg-separator">records</span>
          </template>
        </template>
        <template v-else-if="viewMode === 'pivot'">
          <span class="vpg-pivot-label">Pivot Table</span>
          <span class="vpg-separator">•</span>
          <span>{{ totalRowCount.toLocaleString() }} source records</span>
        </template>
        <template v-else-if="viewMode === 'chart'">
          <span class="vpg-chart-label">Chart Builder</span>
          <span class="vpg-separator">•</span>
          <span>{{ totalRowCount.toLocaleString() }} records</span>
        </template>
      </div>

      <!-- Pagination controls -->
      <div v-if="enablePagination && viewMode === 'grid' && totalPages > 1" class="vpg-pagination">
        <button
          class="vpg-page-btn"
          :disabled="currentPage === 1"
          @click="currentPage = 1"
        >
          <svg class="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
          </svg>
        </button>
        <button
          class="vpg-page-btn"
          :disabled="currentPage === 1"
          @click="prevPage"
        >
          <svg class="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <span class="vpg-page-info">
          Page {{ currentPage }} of {{ totalPages }}
        </span>
        <button
          class="vpg-page-btn"
          :disabled="currentPage === totalPages"
          @click="nextPage"
        >
          <svg class="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
          </svg>
        </button>
        <button
          class="vpg-page-btn"
          :disabled="currentPage === totalPages"
          @click="currentPage = totalPages"
        >
          <svg class="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 5l7 7-7 7M5 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      <div v-if="viewMode === 'grid' && selectionStats && selectionStats.count > 1" class="vpg-selection-stats">
        <span class="vpg-stat">
          <span class="vpg-stat-label">Count:</span>
          <span class="vpg-stat-value">{{ selectionStats.count }}</span>
        </span>
        <template v-if="selectionStats.numericCount > 0">
          <span class="vpg-stat-divider">|</span>
          <span class="vpg-stat">
            <span class="vpg-stat-label">Sum:</span>
            <span class="vpg-stat-value">{{ formatStatValue(selectionStats.sum) }}</span>
          </span>
          <span class="vpg-stat-divider">|</span>
          <span class="vpg-stat">
            <span class="vpg-stat-label">Avg:</span>
            <span class="vpg-stat-value">{{ formatStatValue(selectionStats.avg) }}</span>
          </span>
        </template>
      </div>

      <div class="vpg-footer-right">
        <div v-if="isDemo" class="vpg-demo-banner">
          <span class="vpg-demo-badge">DEMO</span>
          <span>Pro features enabled</span>
          <a href="https://tiny-pivot.com/pricing?product=ui" target="_blank" rel="noopener">Get License →</a>
        </div>
        <span v-else-if="showWatermark" class="vpg-watermark-inline">
          <a href="https://tiny-pivot.com" target="_blank" rel="noopener">
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /></svg>
            Powered by TinyPivot
          </a>
        </span>
      </div>
    </div>

    <!-- Vertical Resize Handle -->
    <div
      v-if="enableVerticalResize"
      class="vpg-vertical-resize-handle"
      @mousedown="startVerticalResize"
    >
      <div class="vpg-resize-grip">
        <span />
        <span />
        <span />
      </div>
    </div>

    <!-- Filter Dropdown Portal -->
    <Teleport to="body">
      <div
        v-if="activeFilterColumn"
        class="vpg-filter-portal"
        :style="{
          position: 'fixed',
          top: `${filterDropdownPosition.top}px`,
          left: `${filterDropdownPosition.left}px`,
          maxHeight: `${filterDropdownPosition.maxHeight}px`,
          zIndex: 9999,
        }"
      >
        <ColumnFilter
          :column-id="activeFilterColumn"
          :column-name="activeFilterColumn"
          :stats="getColumnStats(activeFilterColumn)"
          :selected-values="getColumnFilterValues(activeFilterColumn)"
          :sort-direction="getSortDirection(activeFilterColumn)"
          :numeric-range="getNumericRangeFilter(activeFilterColumn)"
          :date-range="getDateRangeFilter(activeFilterColumn)"
          :number-format="numberFormat"
          :date-format="dateFormat"
          @filter="(values) => handleFilter(activeFilterColumn!, values)"
          @range-filter="(range) => handleRangeFilter(activeFilterColumn!, range)"
          @date-range-filter="(range) => handleDateRangeFilter(activeFilterColumn!, range)"
          @sort="(dir) => handleSort(activeFilterColumn!, dir)"
          @close="closeFilterDropdown"
        />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.vpg-data-grid {
  display: flex;
  flex-direction: column;
  background: var(--vpg-surface-bg);
  border-radius: 0.5rem;
  overflow: hidden;
  border: 1px solid var(--vpg-border-default);
  box-shadow: 0 1px 3px 0 rgb(0 0 0 / 0.1);
  margin-bottom: 1.5rem;
  position: relative;
}

.vpg-icon {
  width: 1rem;
  height: 1rem;
}

.vpg-icon-sm {
  width: 0.875rem;
  height: 0.875rem;
}

.vpg-icon-xs {
  width: 0.75rem;
  height: 0.75rem;
}

.vpg-icon-lg {
  width: 3rem;
  height: 3rem;
}

/* Toolbar */
.vpg-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.5rem 1rem;
  background: var(--vpg-surface-panel);
  border-bottom: 1px solid var(--vpg-border-default);
}

.vpg-toolbar-left {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.vpg-toolbar-right {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.vpg-view-toggle {
  display: flex;
  background: var(--vpg-surface-elevated);
  border-radius: 0.5rem;
  border: 1px solid var(--vpg-border-default);
  overflow: hidden;
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
}

.vpg-view-btn {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--vpg-text-secondary);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-view-btn:hover {
  background: var(--vpg-surface-panel);
}

.vpg-view-btn.active {
  background: var(--vpg-accent);
  color: var(--vpg-text-inverse);
  box-shadow: inset 0 2px 4px 0 rgb(0 0 0 / 0.1);
}

.vpg-view-btn.vpg-pivot-btn.active {
  background: var(--vpg-accent);
}

.vpg-font-size-control {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.vpg-label {
  font-size: 0.75rem;
  color: var(--vpg-text-secondary);
}

.vpg-font-size-toggle {
  display: flex;
  background: var(--vpg-surface-elevated);
  border-radius: 0.25rem;
  border: 1px solid var(--vpg-border-default);
  overflow: hidden;
}

.vpg-font-size-btn {
  padding: 0.25rem 0.5rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--vpg-text-secondary);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-font-size-btn:hover {
  background: var(--vpg-surface-hover);
}

.vpg-font-size-btn.active {
  background: var(--vpg-accent);
  color: var(--vpg-text-inverse);
}

.vpg-filter-info {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
  color: var(--vpg-text-secondary);
}

.vpg-filter-info svg {
  color: var(--vpg-accent);
}

.vpg-reset-data-btn {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 500;
  border-radius: 0.375rem;
  background: var(--vpg-highlight-bg);
  border: 1px solid var(--vpg-highlight-border);
  color: var(--vpg-highlight-text);
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-reset-data-btn:hover {
  background: var(--vpg-highlight-border);
  border-color: var(--vpg-highlight-text);
}

.vpg-reset-data-btn svg {
  width: 1rem;
  height: 1rem;
}

.vpg-config-toggle {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 500;
  border-radius: 0.375rem;
  background: var(--vpg-surface-elevated);
  border: 1px solid var(--vpg-border-default);
  color: var(--vpg-text-secondary);
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-config-toggle:hover {
  background: var(--vpg-surface-panel);
}

.vpg-config-toggle.active {
  background: var(--vpg-accent-soft-bg);
  border-color: var(--vpg-accent);
  color: var(--vpg-accent);
}

.vpg-pivot-status {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
  color: var(--vpg-state-success);
}

.vpg-clear-filters {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.75rem;
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--vpg-text-secondary);
  background: var(--vpg-surface-elevated);
  border: 1px solid var(--vpg-border-default);
  border-radius: 0.375rem;
  cursor: pointer;
  transition: all 0.15s;
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
}

.vpg-clear-filters:hover {
  background: var(--vpg-surface-panel);
  border-color: var(--vpg-border-strong);
}

/* Grid Container */
.vpg-grid-container {
  flex: 1;
  overflow: auto;
  position: relative;
  background: rgba(248, 250, 252, 0.3);
  isolation: isolate;
}

.vpg-grid-container:focus {
  outline: none;
}

.vpg-loading {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.95);
  z-index: 10;
}

.vpg-spinner {
  width: 2rem;
  height: 2rem;
  border: 2px solid var(--vpg-border-default);
  border-top-color: var(--vpg-accent);
  border-radius: 50%;
  animation: vpg-spin 1s linear infinite;
}

@keyframes vpg-spin {
  to {
    transform: rotate(360deg);
  }
}

.vpg-loading span {
  margin-top: 0.5rem;
  font-size: 0.875rem;
  color: var(--vpg-text-secondary);
}

.vpg-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 5rem;
  gap: 0.75rem;
}

.vpg-empty-icon {
  width: 5rem;
  height: 5rem;
  border-radius: 50%;
  background: var(--vpg-surface-hover);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--vpg-border-strong);
  margin-bottom: 0.5rem;
}

.vpg-empty-icon.vpg-warning {
  background: var(--vpg-highlight-bg);
  color: var(--vpg-highlight-border);
}

.vpg-empty span {
  color: var(--vpg-text-secondary);
  font-weight: 500;
}

.vpg-clear-link {
  color: var(--vpg-accent);
  font-size: 0.875rem;
  font-weight: 500;
  margin-top: 0.25rem;
  background: transparent;
  border: none;
  cursor: pointer;
}

.vpg-clear-link:hover {
  text-decoration: underline;
}

.vpg-table-wrapper {
  min-height: 100%;
}

.vpg-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}

.vpg-table thead {
  position: sticky;
  top: 0;
  z-index: 20;
  box-shadow: 0 2px 4px -1px rgba(0, 0, 0, 0.1);
}

.vpg-header-cell {
  z-index: 10;
  padding: 0.5rem 0.75rem;
  text-align: left;
  cursor: pointer;
  user-select: none;
  background: var(--vpg-surface-panel);
  transition: all 0.15s;
  border-bottom: 1px solid var(--vpg-border-default);
  border-right: 1px solid var(--vpg-border-subtle);
}

.vpg-header-cell:hover {
  background: var(--vpg-surface-hover);
}

.vpg-header-cell:last-child {
  border-right: none;
}

.vpg-header-cell.vpg-has-filter {
  background: var(--vpg-accent-soft-bg);
}

.vpg-header-cell.vpg-is-sorted {
  background: #eff6ff;
}

.vpg-header-cell.vpg-has-filter.vpg-is-sorted {
  background: #ede9fe;
}

.vpg-header-cell.vpg-is-active {
  background: #e0e7ff;
  box-shadow: inset 0 2px 4px 0 rgb(0 0 0 / 0.1);
}

.vpg-header-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.vpg-header-text {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--vpg-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vpg-header-icons {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  flex-shrink: 0;
}

.vpg-sort-indicator {
  color: #3b82f6;
}

.vpg-filter-indicator {
  color: var(--vpg-accent);
}

.vpg-dropdown-arrow {
  padding: 0.125rem;
  border-radius: 0.25rem;
  color: var(--vpg-border-strong);
  transition: all 0.15s;
  cursor: pointer;
}

.vpg-dropdown-arrow:hover {
  background: var(--vpg-border-default);
  color: var(--vpg-text-secondary);
}

.vpg-header-cell:hover .vpg-dropdown-arrow {
  color: var(--vpg-text-muted);
}

.vpg-row {
  transition: background 0.15s;
}

.vpg-row:nth-child(odd) {
  background: var(--vpg-surface-bg);
}

.vpg-row:nth-child(even) {
  background: var(--vpg-surface-striped);
}

.vpg-row:hover {
  background: var(--vpg-accent-soft-bg);
}

.vpg-cell {
  padding: 0.625rem 1rem;
  font-size: 0.875rem;
  color: var(--vpg-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: cell;
  transition: all 0.15s;
  max-width: 350px;
  border-bottom: 1px solid var(--vpg-border-subtle);
  border-right: 1px solid var(--vpg-surface-panel);
}

.vpg-cell:last-child {
  border-right: none;
}

.vpg-cell:hover {
  box-shadow: inset 0 0 0 2px rgba(129, 140, 248, 0.4);
}

.vpg-cell.vpg-selected {
  background: rgba(224, 231, 255, 0.8);
  box-shadow: inset 0 0 0 2px #818cf8;
}

.vpg-cell.vpg-is-number {
  text-align: right;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--vpg-text-primary);
  font-variant-numeric: tabular-nums;
}

/* Font size variations */
.vpg-data-grid.vpg-font-xs .vpg-cell {
  font-size: 0.75rem;
  padding: 0.375rem 0.75rem;
}

.vpg-data-grid.vpg-font-xs .vpg-header-text {
  font-size: 0.625rem;
}

.vpg-data-grid.vpg-font-sm .vpg-cell {
  font-size: 0.875rem;
  padding: 0.5rem 1rem;
}

.vpg-data-grid.vpg-font-base .vpg-cell {
  font-size: 1rem;
  padding: 0.625rem 1rem;
}

.vpg-data-grid.vpg-font-base .vpg-header-text {
  font-size: 0.75rem;
}

/* Pivot Container */
.vpg-pivot-container {
  display: flex;
  flex: 1;
  gap: 1rem;
  overflow: hidden;
  min-height: 0;
  padding: 1rem;
}

.vpg-pivot-config-panel {
  width: 14rem;
  flex-shrink: 0;
  overflow: hidden;
}

.vpg-pivot-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.vpg-pivot-main.vpg-full-width {
  width: 100%;
}

/* Footer */
.vpg-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem;
  background: rgba(248, 250, 252, 0.8);
  border-top: 1px solid rgba(226, 232, 240, 0.8);
  font-size: 0.875rem;
}

.vpg-footer-left {
  display: flex;
  align-items: center;
  color: var(--vpg-text-secondary);
}

.vpg-filtered-count {
  color: var(--vpg-accent);
  font-weight: 500;
}

.vpg-separator {
  color: var(--vpg-text-muted);
  margin: 0 0.25rem;
}

.vpg-pivot-label {
  color: var(--vpg-accent);
  font-weight: 500;
}

.vpg-footer-right {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.vpg-selection-stats {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.125rem 0.5rem;
  background: rgba(99, 102, 241, 0.08);
  border-radius: 0.25rem;
  border: 1px solid rgba(99, 102, 241, 0.15);
}

.vpg-stat {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.vpg-stat-label {
  font-size: 0.6875rem;
  color: var(--vpg-text-secondary);
  font-weight: 400;
}

.vpg-stat-value {
  font-size: 0.6875rem;
  color: #6366f1;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.vpg-stat-divider {
  color: var(--vpg-border-strong);
}

.vpg-watermark-inline a {
  font-size: 0.75rem;
  color: var(--vpg-text-muted);
  text-decoration: none;
  transition: color 0.15s;
}

.vpg-watermark-inline a:hover {
  color: var(--vpg-text-secondary);
}

/* Demo Banner */
.vpg-demo-banner {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.25rem 0.75rem;
  background: var(--vpg-highlight-bg);
  border: 1px solid var(--vpg-highlight-border);
  border-radius: 0.375rem;
  font-size: 0.75rem;
  color: var(--vpg-highlight-text);
}

.vpg-demo-badge {
  display: inline-flex;
  padding: 0.125rem 0.375rem;
  background: var(--vpg-highlight-text);
  color: var(--vpg-text-inverse);
  font-size: 0.625rem;
  font-weight: 700;
  border-radius: 0.25rem;
  letter-spacing: 0.05em;
}

.vpg-demo-banner a {
  font-weight: 600;
  color: var(--vpg-highlight-text);
  text-decoration: none;
}

.vpg-demo-banner a:hover {
  color: var(--vpg-highlight-text);
  text-decoration: underline;
  opacity: 0.85;
}

/* Scrollbar */
.vpg-grid-container::-webkit-scrollbar {
  width: 0.625rem;
  height: 0.625rem;
}

.vpg-grid-container::-webkit-scrollbar-track {
  background: rgba(241, 245, 249, 0.5);
}

.vpg-grid-container::-webkit-scrollbar-thumb {
  background: rgba(203, 213, 225, 0.8);
  border-radius: 9999px;
}

.vpg-grid-container::-webkit-scrollbar-thumb:hover {
  background: rgba(148, 163, 184, 0.8);
}

.vpg-grid-container::-webkit-scrollbar-corner {
  background: rgba(241, 245, 249, 0.5);
}

/* Toast notification */
.vpg-toast {
  position: absolute;
  top: 1rem;
  right: 1rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  background: var(--vpg-state-success);
  color: var(--vpg-text-inverse);
  border-radius: 0.5rem;
  font-size: 0.875rem;
  font-weight: 500;
  box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.1);
  z-index: 100;
}

.vpg-toast-enter-active,
.vpg-toast-leave-active {
  transition: all 0.2s ease;
}

.vpg-toast-enter-from,
.vpg-toast-leave-to {
  opacity: 0;
  transform: translateY(-0.5rem);
}

/* Search */
.vpg-search-container {
  display: flex;
  align-items: center;
}

.vpg-icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.375rem;
  background: transparent;
  border: none;
  border-radius: 0.375rem;
  color: var(--vpg-text-secondary);
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-icon-btn:hover {
  background: var(--vpg-surface-hover);
  color: var(--vpg-text-secondary);
}

.vpg-search-box {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.625rem;
  background: var(--vpg-surface-panel);
  border: 1px solid transparent;
  border-radius: 0.5rem;
  transition: all 0.15s ease;
}

.vpg-search-box:focus-within {
  background: var(--vpg-surface-elevated);
  border-color: var(--vpg-border-default);
  box-shadow: 0 1px 3px 0 rgb(0 0 0 / 0.05);
}

.vpg-search-icon {
  width: 1rem;
  height: 1rem;
  color: var(--vpg-text-muted);
  flex-shrink: 0;
}

.vpg-search-input {
  border: none;
  outline: none;
  background: transparent;
  font-size: 0.8125rem;
  color: var(--vpg-text-primary);
  width: 200px;
}

.vpg-search-input:focus {
  outline: none;
}

.vpg-search-input::placeholder {
  color: var(--vpg-text-muted);
}

.vpg-search-clear {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.125rem;
  background: var(--vpg-surface-hover);
  border: none;
  border-radius: 50%;
  color: var(--vpg-text-secondary);
  cursor: pointer;
}

.vpg-search-clear:hover {
  background: var(--vpg-border-default);
  color: var(--vpg-text-secondary);
}

.vpg-search-info {
  font-size: 0.75rem;
  color: var(--vpg-text-secondary);
  font-style: italic;
}

/* Export button */
.vpg-export-btn {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--vpg-accent);
  background: var(--vpg-accent-soft-bg);
  border: 1px solid var(--vpg-accent);
  border-radius: 0.375rem;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-export-btn:hover:not(:disabled) {
  background: var(--vpg-accent);
  color: var(--vpg-text-inverse);
}

.vpg-export-btn-disabled,
.vpg-export-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
  background: var(--vpg-surface-hover);
  border-color: var(--vpg-border-default);
  color: var(--vpg-text-muted);
}

/* Column resize handle */
.vpg-resize-handle {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  background: transparent;
  transition: background 0.15s;
}

.vpg-resize-handle:hover {
  background: rgba(79, 70, 229, 0.3);
}

.vpg-header-cell {
  position: relative;
}

.vpg-data-grid.vpg-resizing {
  cursor: col-resize;
  user-select: none;
}

.vpg-data-grid.vpg-resizing .vpg-resize-handle {
  background: rgba(79, 70, 229, 0.3);
}

/* Vertical resize handle */
.vpg-vertical-resize-handle {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 8px;
  cursor: row-resize;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  transition: background 0.15s;
}

.vpg-vertical-resize-handle:hover {
  background: rgba(79, 70, 229, 0.1);
}

.vpg-vertical-resize-handle:hover .vpg-resize-grip span {
  background: rgba(79, 70, 229, 0.6);
}

.vpg-resize-grip {
  display: flex;
  gap: 2px;
  padding: 2px 8px;
  border-radius: 4px;
}

.vpg-resize-grip span {
  width: 16px;
  height: 2px;
  background: var(--vpg-border-strong);
  border-radius: 1px;
  transition: background 0.15s;
}

.vpg-data-grid.vpg-resizing-vertical {
  cursor: row-resize;
  user-select: none;
}

.vpg-data-grid.vpg-resizing-vertical .vpg-vertical-resize-handle {
  background: rgba(79, 70, 229, 0.15);
}

.vpg-data-grid.vpg-resizing-vertical .vpg-resize-grip span {
  background: rgba(79, 70, 229, 0.8);
}

/* Pagination */
.vpg-pagination {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.vpg-page-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  background: var(--vpg-surface-elevated);
  border: 1px solid var(--vpg-border-default);
  border-radius: 0.25rem;
  color: var(--vpg-text-secondary);
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-page-btn:hover:not(:disabled) {
  background: var(--vpg-surface-panel);
  border-color: var(--vpg-border-strong);
}

.vpg-page-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.vpg-page-info {
  font-size: 0.75rem;
  color: var(--vpg-text-secondary);
  padding: 0 0.5rem;
}

.vpg-filtered-note {
  font-size: 0.75rem;
  color: var(--vpg-text-muted);
  margin-left: 0.25rem;
}

/* Dark theme */
.vpg-data-grid.vpg-theme-dark {
  background: var(--vpg-surface-panel);
}

.vpg-theme-dark .vpg-toolbar {
  background: var(--vpg-surface-bg);
}

.vpg-theme-dark .vpg-view-btn:hover {
  background: var(--vpg-surface-hover);
}

.vpg-theme-dark .vpg-grid-container {
  background: rgba(15, 23, 42, 0.5);
}

.vpg-theme-dark .vpg-header-cell {
  background: var(--vpg-surface-bg);
}

.vpg-theme-dark .vpg-header-text {
  color: var(--vpg-text-primary);
}

.vpg-theme-dark .vpg-dropdown-arrow {
  color: var(--vpg-text-muted);
}

.vpg-theme-dark .vpg-dropdown-arrow:hover {
  background: var(--vpg-border-strong);
  color: var(--vpg-text-primary);
}

.vpg-theme-dark .vpg-row:nth-child(odd) {
  background: var(--vpg-surface-panel);
}

.vpg-theme-dark .vpg-row:nth-child(even) {
  background: var(--vpg-surface-striped);
}

.vpg-theme-dark .vpg-row:hover {
  background: var(--vpg-accent-soft-bg);
}

.vpg-theme-dark .vpg-cell {
  border-color: var(--vpg-border-default);
}

.vpg-theme-dark .vpg-cell:hover {
  box-shadow: inset 0 0 0 2px rgba(129, 140, 248, 0.5);
}

.vpg-theme-dark .vpg-cell.vpg-selected {
  background: rgba(99, 102, 241, 0.3);
  box-shadow: inset 0 0 0 2px #818cf8;
}

.vpg-theme-dark .vpg-footer {
  background: rgba(15, 23, 42, 0.8);
  border-color: var(--vpg-border-default);
}

.vpg-theme-dark .vpg-selection-stats {
  background: rgba(99, 102, 241, 0.1);
  border-color: rgba(99, 102, 241, 0.2);
}

.vpg-theme-dark .vpg-stat-value {
  color: #a5b4fc;
}

.vpg-theme-dark .vpg-search-box {
  background: var(--vpg-surface-hover);
}

.vpg-theme-dark .vpg-search-box:focus-within {
  border-color: var(--vpg-border-strong);
}

.vpg-theme-dark .vpg-search-clear:hover {
  background: var(--vpg-border-strong);
  color: var(--vpg-text-primary);
}

.vpg-theme-dark .vpg-clear-filters {
  color: var(--vpg-text-primary);
}

.vpg-theme-dark .vpg-clear-filters:hover {
  background: var(--vpg-surface-hover);
}

.vpg-theme-dark .vpg-page-btn {
  color: var(--vpg-text-primary);
}

.vpg-theme-dark .vpg-page-btn:hover:not(:disabled) {
  background: var(--vpg-surface-hover);
}

.vpg-theme-dark .vpg-export-btn-disabled,
.vpg-theme-dark .vpg-export-btn:disabled {
  opacity: 0.5;
  background: var(--vpg-surface-hover);
  border-color: var(--vpg-border-strong);
  color: var(--vpg-text-muted);
}

.vpg-theme-dark .vpg-config-toggle:hover {
  background: var(--vpg-surface-hover);
}

.vpg-theme-dark .vpg-watermark-inline a {
  color: var(--vpg-text-secondary);
}

.vpg-theme-dark .vpg-watermark-inline a:hover {
  color: #cbd5e1;
}

.vpg-theme-dark .vpg-vertical-resize-handle:hover .vpg-resize-grip span {
  background: rgba(129, 140, 248, 0.6);
}

.vpg-theme-dark.vpg-resizing-vertical .vpg-resize-grip span {
  background: rgba(129, 140, 248, 0.8);
}

/* Striped rows (toggleable) */
.vpg-data-grid:not(.vpg-striped) .vpg-row:nth-child(even) {
  background: inherit;
}

.vpg-theme-dark:not(.vpg-striped) .vpg-row:nth-child(odd),
.vpg-theme-dark:not(.vpg-striped) .vpg-row:nth-child(even) {
  background: var(--vpg-surface-panel);
}

/* AI Analyst View */
.vpg-ai-view {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* AI Analyst Button */
.vpg-view-btn.vpg-ai-btn.active {
  background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
}

.vpg-view-btn.vpg-ai-btn.vpg-pro-feature {
  cursor: not-allowed;
  opacity: 0.7;
}

.vpg-pro-badge {
  display: inline-flex;
  padding: 0.0625rem 0.25rem;
  font-size: 0.5625rem;
  font-weight: 600;
  background: linear-gradient(135deg, #f59e0b 0%, #f97316 100%);
  color: var(--vpg-text-inverse);
  border-radius: 0.25rem;
  text-transform: uppercase;
  letter-spacing: 0.025em;
}

/* Chart View */
.vpg-chart-view {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.vpg-chart-filter-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  background: var(--vpg-highlight-bg);
  border-bottom: 1px solid var(--vpg-highlight-border);
  font-size: 0.75rem;
  color: var(--vpg-highlight-text);
}

.vpg-chart-clear-filters {
  margin-left: auto;
  padding: 0.25rem 0.5rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--vpg-highlight-text);
  background: transparent;
  border: 1px solid var(--vpg-highlight-border);
  border-radius: 0.25rem;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-chart-clear-filters:hover {
  background: var(--vpg-highlight-bg);
}

.vpg-chart-label {
  color: var(--vpg-highlight-text);
  font-weight: 500;
}
</style>
