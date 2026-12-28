/**
 * TinyPivot React - Main DataGrid Component
 * Excel-like data grid with optional pivot table functionality
 */
import type {
  AIAnalystConfig,
  AIConversationUpdateEvent,
  AIDataLoadedEvent,
  AIErrorEvent,
  AIQueryExecutedEvent,
  ChartConfig,
  ChartThemePreset,
  DataGridViewMode,
  DateFormat,
  DateRange,
  DrillThroughResult,
  NumberFormat,
  PivotConfig as PivotConfigType,
  PivotLayout,
  Theme,
} from '@smallwebco/tinypivot-core'
import type { AIAnalystHandle } from './AIAnalyst'
import { selectionBounds as boundsBetween, canUseDrillThrough, formatDate as coreFormatDate, formatNumber as coreFormatNumber, describeFilter, getDrillThroughRows, getFieldUniqueValues, heightToFill, isNarrowGrid, measureFill, selectionCellClass, snapToFill } from '@smallwebco/tinypivot-core'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useExcelGrid } from '../hooks/useExcelGrid'
import {
  copyToClipboard,
  exportPivotToCSV,
  exportPivotToXLSX,
  exportToCSV,
  exportToXLSX,
  formatSelectionForClipboard,
} from '../hooks/useGridFeatures'
import { useLicense } from '../hooks/useLicense'
import { usePivotTable } from '../hooks/usePivotTable'
import { AIAnalyst } from './AIAnalyst'
import { ChartBuilder } from './ChartBuilder'
import { ColumnFilter } from './ColumnFilter'
import { DrillThroughModal } from './DrillThroughModal'
import { ExportMenu } from './ExportMenu'
import { FilterBar } from './FilterBar'
import { PivotConfig } from './PivotConfig'
import { PivotSkeleton } from './PivotSkeleton'

// Re-export AI types for public API
export type { AIAnalystConfig, AIConversationUpdateEvent, AIDataLoadedEvent, AIErrorEvent, AIQueryExecutedEvent }

interface DataGridProps {
  data: Record<string, unknown>[]
  loading?: boolean
  rowHeight?: number
  headerHeight?: number
  fontSize?: 'xs' | 'sm' | 'base'
  showPivot?: boolean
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
  /** Number display format */
  numberFormat?: NumberFormat
  /** Date display format */
  dateFormat?: DateFormat
  /** Override auto-detected chart field roles per column name */
  fieldRoleOverrides?: Record<string, import('@smallwebco/tinypivot-core').FieldRole>
  /** AI Data Analyst configuration (Pro feature, disabled by default) */
  aiAnalyst?: AIAnalystConfig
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
  onCellClick?: (payload: {
    row: number
    col: number
    value: unknown
    rowData: Record<string, unknown>
  }) => void
  onSelectionChange?: (payload: { cells: Array<{ row: number, col: number }>, values: unknown[] }) => void
  onExport?: (payload: { rowCount: number, filename: string }) => void
  onCopy?: (payload: { text: string, cellCount: number }) => void
  // AI Analyst events
  onAIDataLoaded?: (payload: AIDataLoadedEvent) => void
  onAIConversationUpdate?: (payload: AIConversationUpdateEvent) => void
  onAIQueryExecuted?: (payload: AIQueryExecutedEvent) => void
  onAIError?: (payload: AIErrorEvent) => void
  // Drill-down/through events
  onCollapseChange?: (collapsedPaths: string[]) => void
  onDrillThrough?: (result: DrillThroughResult) => void
  // View / config change callbacks
  onViewModeChange?: (mode: DataGridViewMode) => void
  onPivotConfigChange?: (config: PivotConfigType) => void
  onChartConfigChange?: (config: ChartConfig) => void
  onChartThemeChange?: (preset: import('@smallwebco/tinypivot-core').ChartThemePreset) => void
}

const MIN_COL_WIDTH = 120
const MAX_COL_WIDTH = 350

export function DataGrid({
  data,
  loading = false,
  fontSize: initialFontSize = 'xs',
  showPivot = true,
  enableExport = true,
  enableSearch = true,
  enablePagination = false,
  pageSize = 50,
  enableColumnResize = true,
  enableClipboard = true,
  theme = 'light',
  stripedRows = true,
  exportFilename = 'data-export.csv',
  enableVerticalResize = true,
  initialHeight = 600,
  minHeight = 300,
  maxHeight = 1200,
  fillHeight = false,
  numberFormat = 'us',
  dateFormat = 'iso',
  fieldRoleOverrides,
  aiAnalyst,
  enableDrillDown = true,
  enableDrillThrough = true,
  pivotLayout = 'grouped',
  viewMode: controlledViewMode,
  pivotConfig: controlledPivotConfig,
  chartConfig: controlledChartConfig,
  chartTheme,
  filterFields,
  onCellClick,
  onExport,
  onCopy,
  onAIDataLoaded,
  onAIConversationUpdate,
  onAIQueryExecuted,
  onAIError,
  onCollapseChange,
  onDrillThrough,
  onViewModeChange,
  onPivotConfigChange,
  onChartConfigChange,
  onChartThemeChange,
}: DataGridProps) {
  const { showWatermark, canUsePivot, canUseCharts, canUseAIAnalyst, canUseXlsxExport, isDemo, licenseInfo } = useLicense()

  // Drill-through state
  const [drillThroughResult, setDrillThroughResult] = useState<DrillThroughResult | null>(null)
  const [showDrillThroughModal, setShowDrillThroughModal] = useState(false)

  // Check if AI Analyst should be shown (enabled in config + licensed)
  const showAIAnalyst = aiAnalyst?.enabled && canUseAIAnalyst

  // Theme handling
  const currentTheme = useMemo(() => {
    if (theme === 'auto') {
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    return theme
  }, [theme])

  // State
  const [currentFontSize, setCurrentFontSize] = useState(initialFontSize)
  const [globalSearchTerm, setGlobalSearchTerm] = useState('')
  const [showSearchInput, setShowSearchInput] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({})
  const [resizingColumnId, setResizingColumnId] = useState<string | null>(null)
  const [resizeStartX, setResizeStartX] = useState(0)
  const [resizeStartWidth, setResizeStartWidth] = useState(0)
  const [gridHeight, setGridHeight] = useState(initialHeight)
  const rootRef = useRef<HTMLDivElement>(null)
  const [filling, setFilling] = useState(fillHeight)
  /** The height that reaches the container's bottom, measured when a drag starts; null when the container has no bottom of its own. */
  const dragFillRef = useRef<number | null>(null)

  useEffect(() => {
    setFilling(fillHeight)
  }, [fillHeight])

  // While filling, follow the container's size.
  useEffect(() => {
    const root = rootRef.current
    if (!filling || !root?.parentElement || typeof ResizeObserver === 'undefined')
      return
    const fit = () => {
      const geometry = measureFill(root)
      if (geometry)
        setGridHeight(Math.max(minHeight, heightToFill(geometry)))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(root.parentElement)
    window.addEventListener('resize', fit)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [filling, minHeight])

  // The layout follows the grid's own width, not the window's, so a grid in a narrow column stacks too.
  const [isNarrow, setIsNarrow] = useState(false)
  useEffect(() => {
    const root = rootRef.current
    if (!root || typeof ResizeObserver === 'undefined')
      return
    const measure = () => setIsNarrow(previous => isNarrowGrid(root.clientWidth, previous))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  const [isResizingVertically, setIsResizingVertically] = useState(false)
  const [verticalResizeStartY, setVerticalResizeStartY] = useState(0)
  const [verticalResizeStartHeight, setVerticalResizeStartHeight] = useState(0)
  const [showCopyToast, setShowCopyToast] = useState(false)
  const [copyToastMessage, setCopyToastMessage] = useState('')
  const [viewMode, setViewModeState] = useState<DataGridViewMode>(controlledViewMode ?? 'grid')

  const setViewMode = useCallback((next: DataGridViewMode) => {
    setViewModeState(next)
    onViewModeChange?.(next)
  }, [onViewModeChange])

  useEffect(() => {
    if (controlledViewMode !== undefined) {
      setViewModeState(controlledViewMode)
    }
  }, [controlledViewMode])

  // AI Analyst ref (for accessing loadFullData)
  const aiAnalystRef = useRef<AIAnalystHandle>(null)

  // AI-loaded data (replaces current data when AI loads results)
  const [aiLoadedData, setAiLoadedData] = useState<Record<string, unknown>[] | null>(null)

  // Loading state for full data reset
  const [isLoadingFullData, setIsLoadingFullData] = useState(false)

  // New data from the parent replaces whatever the AI Analyst loaded over the old data.
  useEffect(() => {
    setAiLoadedData(null)
  }, [data])

  // Data to display - AI loaded data takes precedence
  const displayData = useMemo(() => aiLoadedData || data, [aiLoadedData, data])
  const [_chartConfig, setChartConfig] = useState<ChartConfig | null>(null)

  const handleChartConfigChange = useCallback((config: ChartConfig) => {
    setChartConfig(config)
    onChartConfigChange?.(config)
  }, [onChartConfigChange])
  const [showPivotConfig, setShowPivotConfig] = useState(true)
  const [draggingField, setDraggingField] = useState<string | null>(null)
  const [activeFilterColumn, setActiveFilterColumn] = useState<string | null>(null)
  const [filterDropdownPosition, setFilterDropdownPosition] = useState({ top: 0, left: 0, maxHeight: 400 })
  const [selectedCell, setSelectedCell] = useState<{ row: number, col: number } | null>(null)
  const [selectionStart, setSelectionStart] = useState<{ row: number, col: number } | null>(null)
  const [selectionEnd, setSelectionEnd] = useState<{ row: number, col: number } | null>(null)
  const [isSelecting, setIsSelecting] = useState(false)

  const tableContainerRef = useRef<HTMLDivElement>(null)
  const tableBodyRef = useRef<HTMLTableSectionElement>(null)

  const fontSizeOptions = [
    { value: 'xs' as const, label: 'S' },
    { value: 'sm' as const, label: 'M' },
    { value: 'base' as const, label: 'L' },
  ]

  // Grid composable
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
  } = useExcelGrid({ data: displayData, enableSorting: true, enableFiltering: true })

  const sortingState = table.getState().sorting

  // Dashboard filters, each with what it is set to now
  const filterBarFields = useMemo(() => (filterFields ?? [])
    .filter(field => columnKeys.includes(field))
    .map(field => ({
      field,
      summary: describeFilter({ values: getColumnFilterValues(field), numericRange: getNumericRangeFilter(field), dateRange: getDateRangeFilter(field) }, numberFormat),
    })), [filterFields, columnKeys, columnFilters, getColumnFilterValues, getNumericRangeFilter, getDateRangeFilter, numberFormat])

  // Filtered data for pivot table
  const filteredDataForPivot = useMemo(() => {
    const filteredRows = table.getFilteredRowModel().rows
    return filteredRows.map(row => row.original)
  }, [table, displayData, columnFilters, sortingState])

  // Pivot table composable
  const {
    rowFields: pivotRowFields,
    columnFields: pivotColumnFields,
    valueFields: pivotValueFields,
    showRowTotals: pivotShowRowTotals,
    showColumnTotals: pivotShowColumnTotals,
    calculatedFields: pivotCalculatedFields,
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
    autoSuggestConfig,
    setShowRowTotals: setPivotShowRowTotals,
    setShowColumnTotals: setPivotShowColumnTotals,
    setRowFields,
    setColumnFields,
    addCalculatedField,
    removeCalculatedField,
    toggleCollapsedPath,
    fieldFilters: pivotFieldFilters,
    activeFieldFilters: pivotActiveFieldFilters,
    setFieldFilter: setPivotFieldFilter,
    applyConfig: applyPivotConfig,
  } = usePivotTable(filteredDataForPivot, enableDrillDown)

  // Stacked, the field list would push a finished pivot out of view, so it starts closed. A host that
  // drives the view itself (as Studio does, with its own Customize button) keeps it open.
  useEffect(() => {
    if (isNarrow && pivotIsConfigured && controlledViewMode === undefined)
      setShowPivotConfig(false)
  }, [isNarrow]) // Only on becoming narrow: finishing a pivot by hand must not close the list.

  // Sync externally supplied pivotConfig (e.g. from AI/MCP tools)
  useEffect(() => {
    if (controlledPivotConfig) {
      applyPivotConfig(controlledPivotConfig)
    }
  }, [controlledPivotConfig, displayData, applyPivotConfig])

  // Notify parent when pivot configuration changes
  useEffect(() => {
    onPivotConfigChange?.({
      rowFields: pivotRowFields,
      columnFields: pivotColumnFields,
      valueFields: pivotValueFields,
      showRowTotals: pivotShowRowTotals,
      showColumnTotals: pivotShowColumnTotals,
      calculatedFields: pivotCalculatedFields,
      fieldFilters: pivotFieldFilters,
    })
  }, [pivotRowFields, pivotColumnFields, pivotValueFields, pivotShowRowTotals, pivotShowColumnTotals, pivotCalculatedFields, pivotFieldFilters, onPivotConfigChange])

  // Unique values per axis field — powers the axis filter UI in PivotConfig
  const getPivotFieldValues = useCallback(
    (field: string): string[] => getFieldUniqueValues(filteredDataForPivot, field),
    [filteredDataForPivot],
  )

  const handleToggleCollapse = useCallback(
    (key: string, altKey: boolean) => {
      const next = toggleCollapsedPath(key, altKey, pivotRowFields, pivotResult)
      onCollapseChange?.(Array.from(next))
    },
    [toggleCollapsedPath, pivotRowFields, pivotResult, onCollapseChange],
  )

  const handleDrillThroughCell = useCallback(
    (payload: { rowPath: string[], columnPath: string[], valueFieldIndex: number }) => {
      if (!enableDrillThrough)
        return

      if (!canUseDrillThrough(licenseInfo)) {
        console.warn('[TinyPivot] "Drill-through" requires a Pro license. Visit https://tiny-pivot.com/pricing?product=ui to upgrade.')
        return
      }

      const pivotConfig = {
        rowFields: pivotRowFields,
        columnFields: pivotColumnFields,
        valueFields: pivotValueFields,
        showRowTotals: pivotShowRowTotals,
        showColumnTotals: pivotShowColumnTotals,
        fieldFilters: pivotActiveFieldFilters,
      }

      const result = getDrillThroughRows(
        filteredDataForPivot,
        pivotConfig,
        payload.rowPath,
        payload.columnPath,
        payload.valueFieldIndex,
      )

      setDrillThroughResult(result)
      setShowDrillThroughModal(true)
      onDrillThrough?.(result)
    },
    [
      enableDrillThrough,
      licenseInfo,
      pivotRowFields,
      pivotColumnFields,
      pivotValueFields,
      pivotShowRowTotals,
      pivotShowColumnTotals,
      pivotActiveFieldFilters,
      filteredDataForPivot,
      onDrillThrough,
    ],
  )

  const handleCloseDrillThroughModal = useCallback(() => {
    setShowDrillThroughModal(false)
  }, [])

  // Active filters info for display
  const activeFilterInfo = useMemo(() => {
    if (activeFilters.length === 0)
      return null
    return activeFilters.map((f) => {
      if (f.type === 'range' && f.range) {
        // Format numeric range filter display
        const parts = []
        if (f.range.min !== null)
          parts.push(`\u2265 ${f.range.min}`)
        if (f.range.max !== null)
          parts.push(`\u2264 ${f.range.max}`)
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
          parts.push(`from ${coreFormatDate(f.dateRange.min, dateFormat)}`)
        if (f.dateRange.max !== null)
          parts.push(`to ${coreFormatDate(f.dateRange.max, dateFormat)}`)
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
  }, [activeFilters, dateFormat])

  // Rows - depends on displayData, columnFilters, and sortingState to recompute when data/filters/sort change
  const rows = useMemo(() => table.getFilteredRowModel().rows, [table, displayData, columnFilters, sortingState])

  // Filtered data based on global search
  const searchFilteredData = useMemo(() => {
    if (!globalSearchTerm.trim() || !enableSearch) {
      return rows
    }
    const term = globalSearchTerm.toLowerCase().trim()
    return rows.filter((row) => {
      for (const col of columnKeys) {
        const value = row.original[col]
        if (value === null || value === undefined)
          continue
        if (String(value).toLowerCase().includes(term)) {
          return true
        }
      }
      return false
    })
  }, [rows, globalSearchTerm, enableSearch, columnKeys])

  // Paginated rows
  const totalSearchedRows = searchFilteredData.length
  const totalPages = useMemo(() => {
    if (!enablePagination)
      return 1
    return Math.max(1, Math.ceil(totalSearchedRows / pageSize))
  }, [enablePagination, totalSearchedRows, pageSize])

  const paginatedRows = useMemo(() => {
    if (!enablePagination)
      return searchFilteredData
    const start = (currentPage - 1) * pageSize
    const end = start + pageSize
    return searchFilteredData.slice(start, end)
  }, [enablePagination, searchFilteredData, currentPage, pageSize])

  // Reset to page 1 when filters or search changes
  useEffect(() => {
    setCurrentPage(1)
  }, [columnFilters, globalSearchTerm])

  // Selection bounds
  const selectionBounds = useMemo(
    () => (selectionStart && selectionEnd ? boundsBetween(selectionStart, selectionEnd) : null),
    [selectionStart, selectionEnd],
  )

  // Selection stats
  const selectionStats = useMemo(() => {
    if (!selectionBounds)
      return null
    const { minRow, maxRow, minCol, maxCol } = selectionBounds

    const values: number[] = []
    let count = 0

    for (let r = minRow; r <= maxRow; r++) {
      const row = rows[r]
      if (!row)
        continue

      for (let c = minCol; c <= maxCol; c++) {
        const colId = columnKeys[c]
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
  }, [selectionBounds, rows, columnKeys])

  // Calculate column widths
  useEffect(() => {
    // Skip during SSR (no document available)
    if (typeof document === 'undefined')
      return
    if (displayData.length === 0)
      return

    const widths: Record<string, number> = {}
    const sampleSize = Math.min(100, displayData.length)
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return

    ctx.font = '13px system-ui, -apple-system, sans-serif'

    for (const key of columnKeys) {
      let maxWidth = ctx.measureText(key).width + 56

      for (let i = 0; i < sampleSize; i++) {
        const value = displayData[i][key]
        const text = value === null || value === undefined ? '' : String(value)
        const width = ctx.measureText(text).width + 28
        maxWidth = Math.max(maxWidth, width)
      }

      widths[key] = Math.min(Math.max(maxWidth, MIN_COL_WIDTH), MAX_COL_WIDTH)
    }

    setColumnWidths(widths)
  }, [displayData, columnKeys])

  // Column resize handlers
  const startColumnResize = useCallback(
    (columnId: string, event: React.MouseEvent) => {
      if (!enableColumnResize)
        return
      event.preventDefault()
      event.stopPropagation()

      setResizingColumnId(columnId)
      setResizeStartX(event.clientX)
      setResizeStartWidth(columnWidths[columnId] || MIN_COL_WIDTH)
    },
    [enableColumnResize, columnWidths],
  )

  useEffect(() => {
    if (!resizingColumnId)
      return

    const handleResizeMove = (event: MouseEvent) => {
      const diff = event.clientX - resizeStartX
      const newWidth = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, resizeStartWidth + diff))
      setColumnWidths(prev => ({
        ...prev,
        [resizingColumnId]: newWidth,
      }))
    }

    const handleResizeEnd = () => {
      setResizingColumnId(null)
    }

    document.addEventListener('mousemove', handleResizeMove)
    document.addEventListener('mouseup', handleResizeEnd)
    return () => {
      document.removeEventListener('mousemove', handleResizeMove)
      document.removeEventListener('mouseup', handleResizeEnd)
    }
  }, [resizingColumnId, resizeStartX, resizeStartWidth])

  // Vertical resize handlers
  const startVerticalResize = useCallback(
    (event: React.MouseEvent) => {
      if (!enableVerticalResize)
        return
      event.preventDefault()

      setIsResizingVertically(true)
      setVerticalResizeStartY(event.clientY)
      setVerticalResizeStartHeight(gridHeight)
      const geometry = rootRef.current && measureFill(rootRef.current)
      const fill = geometry ? heightToFill(geometry) : null
      // A container that just wraps the grid has no bottom of its own to snap to.
      dragFillRef.current = fill !== null && Math.abs(fill - gridHeight) > 1 ? Math.max(minHeight, fill) : null
    },
    [enableVerticalResize, gridHeight, minHeight],
  )

  useEffect(() => {
    if (!isResizingVertically)
      return

    const handleVerticalResizeMove = (event: MouseEvent) => {
      const diff = event.clientY - verticalResizeStartY
      const dragged = Math.max(minHeight, Math.min(maxHeight, verticalResizeStartHeight + diff))
      const fill = dragFillRef.current
      const { height, filled } = fill === null ? { height: dragged, filled: false } : snapToFill(dragged, fill)
      setGridHeight(height)
      setFilling(filled)
    }

    const handleVerticalResizeEnd = () => {
      setIsResizingVertically(false)
    }

    document.addEventListener('mousemove', handleVerticalResizeMove)
    document.addEventListener('mouseup', handleVerticalResizeEnd)
    return () => {
      document.removeEventListener('mousemove', handleVerticalResizeMove)
      document.removeEventListener('mouseup', handleVerticalResizeEnd)
    }
  }, [isResizingVertically, verticalResizeStartY, verticalResizeStartHeight, minHeight, maxHeight])

  // Export handlers
  const handleExport = useCallback(() => {
    if (viewMode === 'pivot') {
      if (!pivotResult)
        return

      const pivotFilename = exportFilename.replace('.csv', '-pivot.csv')
      exportPivotToCSV(
        {
          headers: pivotResult.headers,
          rowHeaders: pivotResult.rowHeaders,
          data: pivotResult.data,
          rowTotals: pivotResult.rowTotals,
          columnTotals: pivotResult.columnTotals,
          grandTotal: pivotResult.grandTotal,
          showRowTotals: pivotShowRowTotals,
          showColumnTotals: pivotShowColumnTotals,
        },
        pivotRowFields,
        pivotColumnFields,
        pivotValueFields,
        { filename: pivotFilename },
      )

      onExport?.({ rowCount: pivotResult.rowHeaders.length, filename: pivotFilename })
      return
    }

    const dataToExport
      = enableSearch && globalSearchTerm.trim()
        ? searchFilteredData.map(row => row.original)
        : rows.map(row => row.original)

    exportToCSV(dataToExport, columnKeys, {
      filename: exportFilename,
      includeHeaders: true,
    })

    onExport?.({ rowCount: dataToExport.length, filename: exportFilename })
  }, [
    viewMode,
    pivotResult,
    exportFilename,
    pivotShowRowTotals,
    pivotShowColumnTotals,
    pivotRowFields,
    pivotColumnFields,
    pivotValueFields,
    enableSearch,
    globalSearchTerm,
    searchFilteredData,
    rows,
    columnKeys,
    onExport,
  ])

  const handleExportXLSX = useCallback(async () => {
    if (viewMode === 'pivot') {
      if (!pivotResult)
        return

      const xlsxFilename = exportFilename.replace('.csv', '-pivot.xlsx')

      try {
        await exportPivotToXLSX(
          {
            headers: pivotResult.headers,
            rowHeaders: pivotResult.rowHeaders,
            data: pivotResult.data,
            rowTotals: pivotResult.rowTotals,
            columnTotals: pivotResult.columnTotals,
            grandTotal: pivotResult.grandTotal,
            showRowTotals: pivotShowRowTotals,
            showColumnTotals: pivotShowColumnTotals,
          },
          pivotRowFields,
          pivotColumnFields,
          pivotValueFields,
          { filename: xlsxFilename },
          { rows: filteredDataForPivot, columns: columnKeys },
        )
        onExport?.({ rowCount: pivotResult.rowHeaders.length, filename: xlsxFilename })
      }
      catch (err) {
        console.error('[TinyPivot] XLSX pivot export failed:', err)
      }
      return
    }

    const dataToExport
      = enableSearch && globalSearchTerm.trim()
        ? searchFilteredData.map(row => row.original)
        : rows.map(row => row.original)

    const xlsxFilename = exportFilename.replace('.csv', '.xlsx')

    try {
      await exportToXLSX(dataToExport, columnKeys, { filename: xlsxFilename })
      onExport?.({ rowCount: dataToExport.length, filename: xlsxFilename })
    }
    catch (err) {
      console.error('[TinyPivot] XLSX export failed:', err)
    }
  }, [
    viewMode,
    pivotResult,
    exportFilename,
    pivotShowRowTotals,
    pivotShowColumnTotals,
    pivotRowFields,
    pivotColumnFields,
    pivotValueFields,
    enableSearch,
    globalSearchTerm,
    searchFilteredData,
    rows,
    columnKeys,
    filteredDataForPivot,
    onExport,
  ])

  // Copy to clipboard
  const copySelectionToClipboard = useCallback(() => {
    if (!selectionBounds || !enableClipboard)
      return

    const text = formatSelectionForClipboard(
      rows.map(r => r.original),
      columnKeys,
      selectionBounds,
    )

    copyToClipboard(
      text,
      () => {
        const cellCount
          = (selectionBounds.maxRow - selectionBounds.minRow + 1)
            * (selectionBounds.maxCol - selectionBounds.minCol + 1)
        setCopyToastMessage(`Copied ${cellCount} cell${cellCount > 1 ? 's' : ''}`)
        setShowCopyToast(true)
        setTimeout(setShowCopyToast, 2000, false)
        onCopy?.({ text, cellCount })
      },
      (err) => {
        setCopyToastMessage('Copy failed')
        setShowCopyToast(true)
        setTimeout(setShowCopyToast, 2000, false)
        console.error('Copy failed:', err)
      },
    )
  }, [selectionBounds, enableClipboard, rows, columnKeys, onCopy])

  // Cell selection handlers
  const handleMouseDown = useCallback(
    (rowIndex: number, colIndex: number, event: React.MouseEvent) => {
      event.preventDefault()

      if (event.shiftKey && selectedCell) {
        setSelectionEnd({ row: rowIndex, col: colIndex })
      }
      else {
        setSelectedCell({ row: rowIndex, col: colIndex })
        setSelectionStart({ row: rowIndex, col: colIndex })
        setSelectionEnd({ row: rowIndex, col: colIndex })
        setIsSelecting(true)
      }

      const row = rows[rowIndex]
      if (row) {
        const colId = columnKeys[colIndex]
        onCellClick?.({
          row: rowIndex,
          col: colIndex,
          value: row.original[colId],
          rowData: row.original,
        })
      }
    },
    [selectedCell, rows, columnKeys, onCellClick],
  )

  const handleMouseEnter = useCallback(
    (rowIndex: number, colIndex: number) => {
      if (isSelecting) {
        setSelectionEnd({ row: rowIndex, col: colIndex })
      }
    },
    [isSelecting],
  )

  // Track if we're showing AI-shaped data (filtered/aggregated by AI queries)
  const isShowingAIData = aiLoadedData !== null

  // Reset to full original dataset
  // If AI Analyst is enabled and has a selected data source, load full data from that source
  // Otherwise, just clear the AI loaded data to show original props.data
  const resetToFullData = useCallback(async () => {
    // If we have AI Analyst with a selected data source, load full data from it
    if (aiAnalystRef.current?.selectedDataSource) {
      setIsLoadingFullData(true)
      try {
        const fullData = await aiAnalystRef.current.loadFullData()
        if (fullData && fullData.length > 0) {
          setAiLoadedData(fullData)
        }
        else {
          // Fall back to props.data if loading fails
          setAiLoadedData(null)
        }
      }
      catch (err) {
        console.warn('Failed to load full data:', err)
        setAiLoadedData(null)
      }
      finally {
        setIsLoadingFullData(false)
      }
    }
    else {
      // No AI Analyst or no selected data source - just clear filters by resetting to props.data
      setAiLoadedData(null)
    }
    // Also clear any grid filters
    clearAllFilters()
  }, [clearAllFilters])

  // AI Analyst event handlers
  const handleAIDataLoaded = useCallback(
    (payload: AIDataLoadedEvent) => {
      setAiLoadedData(payload.data)
      // Don't auto-switch to grid - let user decide when to view results
      onAIDataLoaded?.(payload)
    },
    [onAIDataLoaded],
  )

  const handleAIConversationUpdate = useCallback(
    (payload: AIConversationUpdateEvent) => {
      onAIConversationUpdate?.(payload)
    },
    [onAIConversationUpdate],
  )

  const handleAIQueryExecuted = useCallback(
    (payload: AIQueryExecutedEvent) => {
      onAIQueryExecuted?.(payload)
    },
    [onAIQueryExecuted],
  )

  const handleAIError = useCallback(
    (payload: AIErrorEvent) => {
      onAIError?.(payload)
    },
    [onAIError],
  )

  useEffect(() => {
    const handleMouseUp = () => setIsSelecting(false)
    document.addEventListener('mouseup', handleMouseUp)
    return () => document.removeEventListener('mouseup', handleMouseUp)
  }, [])

  // Keyboard handling
  useEffect(() => {
    const handleKeydown = (event: KeyboardEvent) => {
      // Handle Ctrl+C / Cmd+C for clipboard
      if ((event.ctrlKey || event.metaKey) && event.key === 'c' && selectionBounds) {
        event.preventDefault()
        copySelectionToClipboard()
        return
      }

      // Handle Escape
      if (event.key === 'Escape') {
        setSelectedCell(null)
        setSelectionStart(null)
        setSelectionEnd(null)
        setShowSearchInput(false)
        setGlobalSearchTerm('')
      }
    }

    document.addEventListener('keydown', handleKeydown)
    return () => document.removeEventListener('keydown', handleKeydown)
  }, [selectionBounds, copySelectionToClipboard])

  // Filter dropdown
  const openFilterDropdown = useCallback(
    (columnId: string, event: React.MouseEvent) => {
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
      let maxDropdownHeight: number

      if (spaceBelow >= 300 || spaceBelow >= spaceAbove) {
        top = rect.bottom + 4
        maxDropdownHeight = Math.min(400, spaceBelow - 4)
      }
      else {
        maxDropdownHeight = Math.min(400, spaceAbove - 4)
        top = rect.top - maxDropdownHeight - 4
      }

      setFilterDropdownPosition({ top, left, maxHeight: maxDropdownHeight })
      setActiveFilterColumn(columnId)
    },
    [],
  )

  const closeFilterDropdown = useCallback(() => {
    setActiveFilterColumn(null)
  }, [])

  const handleFilter = useCallback(
    (columnId: string, values: string[]) => {
      setColumnFilter(columnId, values)
    },
    [setColumnFilter],
  )

  const handleRangeFilter = useCallback(
    (columnId: string, range: import('@smallwebco/tinypivot-core').NumericRange | null) => {
      setNumericRangeFilter(columnId, range)
    },
    [setNumericRangeFilter],
  )

  const handleDateRangeFilter = useCallback(
    (columnId: string, range: DateRange | null) => {
      setDateRangeFilter(columnId, range)
    },
    [setDateRangeFilter],
  )

  const handleSort = useCallback(
    (columnId: string, direction: 'asc' | 'desc' | null) => {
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
    },
    [getSortDirection, toggleSort],
  )

  /** Selection classes for a cell: the range, or the single selected cell, outlined once. */
  const cellSelectionClass = useCallback(
    (rowIndex: number, colIndex: number): string =>
      selectionCellClass(selectionBounds ?? boundsBetween(selectedCell, selectedCell), rowIndex, colIndex),
    [selectionBounds, selectedCell],
  )

  const formatStatValue = (value: number | null): string => {
    if (value === null)
      return '-'
    return coreFormatNumber(value, numberFormat)
  }

  // Format cell value
  const noFormatPatterns
    = /^(?:.*_)?(?:id|code|year|month|quarter|day|week|date|zip|phone|fax|ssn|ein|npi|ndc|gpi|hcpcs|icd|cpt|rx|bin|pcn|group|member|claim|rx_number|script|fill)(?:_.*)?$/i

  const shouldFormatNumber = (columnId: string): boolean => {
    return !noFormatPatterns.test(columnId)
  }

  const formatCellValueDisplay = (value: unknown, columnId: string): string => {
    if (value === null || value === undefined)
      return ''
    if (value === '')
      return ''

    const stats = getColumnStats(columnId)

    if (stats.type === 'date') {
      return coreFormatDate(value, dateFormat)
    }

    if (stats.type === 'number') {
      const num = typeof value === 'number' ? value : Number.parseFloat(String(value))
      if (Number.isNaN(num))
        return String(value)

      if (shouldFormatNumber(columnId) && Math.abs(num) >= 1000) {
        return coreFormatNumber(num, numberFormat)
      }

      if (Number.isInteger(num)) {
        return String(num)
      }
      return coreFormatNumber(num, numberFormat, { maximumFractionDigits: 4 })
    }

    return String(value)
  }

  const totalTableWidth = useMemo(() => {
    return columnKeys.reduce((sum, key) => sum + (columnWidths[key] || MIN_COL_WIDTH), 0)
  }, [columnKeys, columnWidths])

  const activeFilterCount = columnFilters.length

  return (
    <div
      ref={rootRef}
      className={`vpg-data-grid vpg-font-${currentFontSize} vpg-theme-${currentTheme} ${stripedRows ? 'vpg-striped' : ''} ${isNarrow ? 'vpg-narrow' : ''} ${resizingColumnId ? 'vpg-resizing' : ''} ${isResizingVertically ? 'vpg-resizing-vertical' : ''}`}
      style={{ height: `${gridHeight}px` }}
    >
      {/* Copy Toast */}
      {showCopyToast && (
        <div className="vpg-toast">
          <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          {copyToastMessage}
        </div>
      )}

      {/* Toolbar */}
      <div className="vpg-toolbar">
        <div className="vpg-toolbar-left">
          {/* View mode toggle */}
          {showPivot && (
            <div className="vpg-view-toggle">
              {/* AI Analyst button (first, only if enabled) */}
              {showAIAnalyst && (
                <button
                  className={`vpg-view-btn vpg-ai-btn ${viewMode === 'ai' ? 'active' : ''}`}
                  onClick={() => setViewMode('ai')}
                >
                  <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7h1a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2z" />
                  </svg>
                  AI Analyst
                </button>
              )}
              {aiAnalyst?.enabled && !canUseAIAnalyst && (
                <button
                  className="vpg-view-btn vpg-ai-btn vpg-pro-feature"
                  title="AI Analyst (Pro feature)"
                  onClick={e => e.preventDefault()}
                >
                  <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7h1a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2z" />
                  </svg>
                  AI Analyst
                  <span className="vpg-pro-badge">Pro</span>
                </button>
              )}
              <button
                className={`vpg-view-btn ${viewMode === 'grid' ? 'active' : ''}`}
                onClick={() => setViewMode('grid')}
              >
                <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"
                  />
                </svg>
                Grid
              </button>
              <button
                className={`vpg-view-btn vpg-pivot-btn ${viewMode === 'pivot' ? 'active' : ''}`}
                onClick={() => setViewMode('pivot')}
              >
                <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z"
                  />
                </svg>
                Pivot
              </button>
              <button
                className={`vpg-view-btn vpg-chart-btn ${viewMode === 'chart' ? 'active' : ''} ${!canUseCharts ? 'vpg-pro-feature' : ''}`}
                title={canUseCharts ? 'Chart Builder' : 'Chart Builder (Pro feature)'}
                onClick={() => canUseCharts && setViewMode('chart')}
              >
                <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
                  />
                </svg>
                Chart
                {!canUseCharts && <span className="vpg-pro-badge">Pro</span>}
              </button>
            </div>
          )}

          {/* Grid mode controls */}
          {viewMode === 'grid' && (
            <>
              {/* Search */}
              {enableSearch && (
                <div className="vpg-search-container">
                  {!showSearchInput
                    ? (
                        <button
                          className="vpg-icon-btn"
                          title="Search (Ctrl+F)"
                          onClick={() => setShowSearchInput(true)}
                        >
                          <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                            />
                          </svg>
                        </button>
                      )
                    : (
                        <div className="vpg-search-box">
                          <svg
                            className="vpg-search-icon"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                            />
                          </svg>
                          <input
                            type="text"
                            value={globalSearchTerm}
                            onChange={e => setGlobalSearchTerm(e.target.value)}
                            className="vpg-search-input"
                            placeholder="Search all columns..."
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                setShowSearchInput(false)
                                setGlobalSearchTerm('')
                              }
                            }}
                            autoFocus
                          />
                          {globalSearchTerm && (
                            <button className="vpg-search-clear" onClick={() => setGlobalSearchTerm('')}>
                              <svg
                                className="vpg-icon-xs"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M6 18L18 6M6 6l12 12"
                                />
                              </svg>
                            </button>
                          )}
                        </div>
                      )}
                </div>
              )}

              <div className="vpg-font-size-control">
                <span className="vpg-label">Size:</span>
                <div className="vpg-font-size-toggle">
                  {fontSizeOptions.map(opt => (
                    <button
                      key={opt.value}
                      className={`vpg-font-size-btn ${currentFontSize === opt.value ? 'active' : ''}`}
                      onClick={() => setCurrentFontSize(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {activeFilterCount > 0 && (
                <div className="vpg-filter-info">
                  <svg className="vpg-icon" fill="currentColor" viewBox="0 0 20 20">
                    <path
                      fillRule="evenodd"
                      d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z"
                      clipRule="evenodd"
                    />
                  </svg>
                  <span>
                    {activeFilterCount}
                    {' '}
                    filter
                    {activeFilterCount > 1 ? 's' : ''}
                  </span>
                </div>
              )}

              {globalSearchTerm && (
                <div className="vpg-search-info">
                  <span>
                    {totalSearchedRows}
                    {' '}
                    match
                    {totalSearchedRows !== 1 ? 'es' : ''}
                  </span>
                </div>
              )}
            </>
          )}

          {/* Pivot mode controls */}
          {viewMode === 'pivot' && canUsePivot && (
            <>
              <button
                className={`vpg-config-toggle ${showPivotConfig ? 'active' : ''}`}
                onClick={() => setShowPivotConfig(!showPivotConfig)}
              >
                <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4"
                  />
                </svg>
                {showPivotConfig ? 'Hide' : 'Show'}
                {' '}
                Config
              </button>

              {pivotIsConfigured && (
                <div className="vpg-pivot-status">
                  <svg className="vpg-icon" fill="currentColor" viewBox="0 0 20 20">
                    <path
                      fillRule="evenodd"
                      d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
                      clipRule="evenodd"
                    />
                  </svg>
                  <span>Pivot configured</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="vpg-toolbar-right">
          {viewMode === 'grid' && activeFilterCount > 0 && (
            <button className="vpg-clear-filters" onClick={clearAllFilters}>
              <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
              Clear Filters
            </button>
          )}

          {/* Reset to full data button (when showing AI-filtered results) */}
          {viewMode === 'grid' && isShowingAIData && (
            <button
              className={`vpg-reset-data-btn${isLoadingFullData ? ' vpg-loading-btn' : ''}`}
              disabled={isLoadingFullData}
              title="Reset to full dataset"
              onClick={resetToFullData}
            >
              <svg className={`vpg-icon${isLoadingFullData ? ' vpg-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              <span>{isLoadingFullData ? 'Loading...' : 'Full Data'}</span>
            </button>
          )}

          {/* Copy button */}
          {enableClipboard && selectionBounds && viewMode === 'grid' && (
            <button
              className="vpg-icon-btn"
              title="Copy selection (Ctrl+C)"
              onClick={copySelectionToClipboard}
            >
              <svg className="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                />
              </svg>
            </button>
          )}

          {/* Export dropdown menu */}
          {enableExport && viewMode === 'grid' && (
            <ExportMenu
              formats={[
                { key: 'csv', label: 'CSV' },
                { key: 'xlsx', label: 'Excel (.xlsx)', disabled: !canUseXlsxExport, badge: !canUseXlsxExport ? 'Pro' : undefined },
              ]}
              onSelect={key => key === 'csv' ? handleExport() : handleExportXLSX()}
            />
          )}
          {enableExport && viewMode === 'pivot' && pivotIsConfigured && (
            <ExportMenu
              formats={[
                { key: 'csv', label: 'CSV' },
                { key: 'xlsx', label: 'Excel (.xlsx)', disabled: !canUseXlsxExport, badge: !canUseXlsxExport ? 'Pro' : undefined },
              ]}
              onSelect={key => key === 'csv' ? handleExport() : handleExportXLSX()}
            />
          )}
        </div>
      </div>

      {filterBarFields.length > 0 && viewMode !== 'ai' && (
        <FilterBar
          fields={filterBarFields}
          filteredRowCount={filteredRowCount}
          totalRowCount={totalRowCount}
          onOpen={openFilterDropdown}
          onClear={clearAllFilters}
        />
      )}

      {/* AI Analyst View - always render if enabled, use CSS to hide for state preservation */}
      {showAIAnalyst && aiAnalyst && (
        <div className="vpg-ai-view" style={{ display: viewMode === 'ai' ? undefined : 'none' }}>
          <AIAnalyst
            ref={aiAnalystRef}
            config={aiAnalyst}
            theme={currentTheme}
            onDataLoaded={handleAIDataLoaded}
            onConversationUpdate={handleAIConversationUpdate}
            onQueryExecuted={handleAIQueryExecuted}
            onError={handleAIError}
          />
        </div>
      )}

      {/* Grid View */}
      {viewMode === 'grid' && (
        <div ref={tableContainerRef} className="vpg-grid-container" tabIndex={0}>
          {loading && (
            <div className="vpg-loading">
              <div className="vpg-spinner" />
              <span>Loading data...</span>
            </div>
          )}

          {!loading && displayData.length === 0 && (
            <div className="vpg-empty">
              <div className="vpg-empty-icon">
                <svg className="vpg-icon-lg" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={1.5}
                    d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                  />
                </svg>
              </div>
              <span>No data available</span>
            </div>
          )}

          {!loading && displayData.length > 0 && filteredRowCount === 0 && (
            <div className="vpg-empty">
              <div className="vpg-empty-icon vpg-warning">
                <svg className="vpg-icon-lg" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={1.5}
                    d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z"
                  />
                </svg>
              </div>
              <span>No matching records</span>
              <button className="vpg-clear-link" onClick={clearAllFilters}>
                Clear all filters
              </button>
            </div>
          )}

          {!loading && filteredRowCount > 0 && (
            <div className="vpg-table-wrapper">
              <table className="vpg-table" style={{ minWidth: `${totalTableWidth}px` }}>
                <thead>
                  <tr>
                    {columnKeys.map(colId => (
                      <th
                        key={colId}
                        className={`vpg-header-cell ${hasActiveFilter(colId) ? 'vpg-has-filter' : ''} ${getSortDirection(colId) !== null ? 'vpg-is-sorted' : ''} ${activeFilterColumn === colId ? 'vpg-is-active' : ''} ${getColumnStats(colId).type === 'number' ? 'vpg-is-number' : ''}`}
                        style={{
                          width: `${columnWidths[colId] || MIN_COL_WIDTH}px`,
                          minWidth: `${columnWidths[colId] || MIN_COL_WIDTH}px`,
                        }}
                        onClick={(e) => {
                          const target = e.target as HTMLElement
                          if (target.closest('.vpg-dropdown-arrow')) {
                            openFilterDropdown(colId, e)
                          }
                        }}
                      >
                        <div className="vpg-header-content">
                          <span className="vpg-header-text">{colId}</span>
                          <div className="vpg-header-icons">
                            {getSortDirection(colId) && (
                              <span className="vpg-sort-indicator">
                                {getSortDirection(colId) === 'asc'
                                  ? (
                                      <svg
                                        className="vpg-icon-sm"
                                        fill="currentColor"
                                        viewBox="0 0 20 20"
                                      >
                                        <path
                                          fillRule="evenodd"
                                          d="M14.707 12.707a1 1 0 01-1.414 0L10 9.414l-3.293 3.293a1 1 0 01-1.414-1.414l4-4a1 1 0 011.414 0l4 4a1 1 0 010 1.414z"
                                          clipRule="evenodd"
                                        />
                                      </svg>
                                    )
                                  : (
                                      <svg
                                        className="vpg-icon-sm"
                                        fill="currentColor"
                                        viewBox="0 0 20 20"
                                      >
                                        <path
                                          fillRule="evenodd"
                                          d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z"
                                          clipRule="evenodd"
                                        />
                                      </svg>
                                    )}
                              </span>
                            )}
                            {hasActiveFilter(colId) && (
                              <span className="vpg-filter-indicator">
                                <svg
                                  className="vpg-icon-xs"
                                  fill="currentColor"
                                  viewBox="0 0 20 20"
                                >
                                  <path
                                    fillRule="evenodd"
                                    d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z"
                                    clipRule="evenodd"
                                  />
                                </svg>
                              </span>
                            )}
                            <span className="vpg-dropdown-arrow" title="Filter & Sort">
                              <svg
                                className="vpg-icon-sm"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M19 9l-7 7-7-7"
                                />
                              </svg>
                            </span>
                          </div>
                        </div>
                        {enableColumnResize && (
                          <div
                            className="vpg-resize-handle"
                            onMouseDown={e => startColumnResize(colId, e)}
                          />
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody ref={tableBodyRef}>
                  {paginatedRows.map((row, rowIndex) => (
                    <tr key={row.id} className="vpg-row">
                      {columnKeys.map((colId, colIndex) => (
                        <td
                          key={colId}
                          className={`vpg-cell ${cellSelectionClass(rowIndex, colIndex)} ${getColumnStats(colId).type === 'number' ? 'vpg-is-number' : ''}`}
                          data-row={rowIndex}
                          data-col={colIndex}
                          style={{
                            width: `${columnWidths[colId] || MIN_COL_WIDTH}px`,
                            minWidth: `${columnWidths[colId] || MIN_COL_WIDTH}px`,
                          }}
                          onMouseDown={e => handleMouseDown(rowIndex, colIndex, e)}
                          onMouseEnter={() => handleMouseEnter(rowIndex, colIndex)}
                        >
                          {formatCellValueDisplay(row.original[colId], colId)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Pivot View */}
      {viewMode === 'pivot' && (
        <div className="vpg-pivot-container">
          {showPivotConfig && canUsePivot && (
            <div className="vpg-pivot-config-panel">
              <PivotConfig
                availableFields={pivotAvailableFields}
                rowFields={pivotRowFields}
                columnFields={pivotColumnFields}
                valueFields={pivotValueFields}
                showRowTotals={pivotShowRowTotals}
                showColumnTotals={pivotShowColumnTotals}
                calculatedFields={pivotCalculatedFields}
                onShowRowTotalsChange={setPivotShowRowTotals}
                onShowColumnTotalsChange={setPivotShowColumnTotals}
                onClearConfig={clearPivotConfig}
                onAutoSuggest={autoSuggestConfig}
                onDragStart={(field, _e) => setDraggingField(field)}
                onDragEnd={() => setDraggingField(null)}
                onUpdateAggregation={updateValueFieldAggregation}
                onAddRowField={addRowField}
                onRemoveRowField={removeRowField}
                onAddColumnField={addColumnField}
                onRemoveColumnField={removeColumnField}
                onAddValueField={addValueField}
                onRemoveValueField={removeValueField}
                onAddCalculatedField={addCalculatedField}
                onRemoveCalculatedField={removeCalculatedField}
                onUpdateCalculatedField={addCalculatedField}
                theme={currentTheme}
                fieldFilters={pivotFieldFilters}
                getFieldValues={getPivotFieldValues}
                onUpdateFieldFilter={setPivotFieldFilter}
              />
            </div>
          )}

          <div className={`vpg-pivot-main ${!showPivotConfig ? 'vpg-full-width' : ''}`}>
            <PivotSkeleton
              rowFields={pivotRowFields}
              columnFields={pivotColumnFields}
              valueFields={pivotValueFields}
              calculatedFields={pivotCalculatedFields}
              isConfigured={pivotIsConfigured}
              draggingField={draggingField}
              pivotResult={pivotResult}
              hasActiveFieldFilters={Object.keys(pivotFieldFilters).length > 0}
              fontSize={currentFontSize}
              activeFilters={activeFilterInfo}
              totalRowCount={totalRowCount}
              filteredRowCount={filteredRowCount}
              enableDrillDown={enableDrillDown}
              enableDrillThrough={enableDrillThrough}
              pivotLayout={pivotLayout}
              onAddRowField={addRowField}
              onRemoveRowField={removeRowField}
              onAddColumnField={addColumnField}
              onRemoveColumnField={removeColumnField}
              onAddValueField={addValueField}
              onRemoveValueField={removeValueField}
              onUpdateAggregation={updateValueFieldAggregation}
              onReorderRowFields={setRowFields}
              onReorderColumnFields={setColumnFields}
              onToggleCollapse={handleToggleCollapse}
              onDrillThroughCell={handleDrillThroughCell}
              theme={currentTheme}
            />

            <DrillThroughModal
              show={showDrillThroughModal}
              result={drillThroughResult}
              rowFields={pivotRowFields}
              columnFields={pivotColumnFields}
              valueFields={pivotValueFields}
              theme={currentTheme}
              onClose={handleCloseDrillThroughModal}
            />
          </div>
        </div>
      )}

      {/* Chart View */}
      {viewMode === 'chart' && (
        <div className="vpg-chart-view">
          {/* Filter indicator for chart (the filter bar says the same when it is shown) */}
          {activeFilterInfo && activeFilterInfo.length > 0 && filterBarFields.length === 0 && (
            <div className="vpg-chart-filter-bar">
              <svg className="vpg-icon" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M3 3a1 1 0 011-1h12a1 1 0 011 1v3a1 1 0 01-.293.707L12 11.414V15a1 1 0 01-.293.707l-2 2A1 1 0 018 17v-5.586L3.293 6.707A1 1 0 013 6V3z" clipRule="evenodd" />
              </svg>
              <span>
                Chart showing
                {filteredRowCount.toLocaleString()}
                {' '}
                of
                {totalRowCount.toLocaleString()}
                {' '}
                records
              </span>
              <button className="vpg-chart-clear-filters" onClick={clearAllFilters}>
                Clear filters
              </button>
            </div>
          )}
          <ChartBuilder
            data={filteredDataForPivot}
            theme={currentTheme}
            chartTheme={chartTheme}
            fieldRoleOverrides={fieldRoleOverrides}
            initialConfig={controlledChartConfig}
            onConfigChange={handleChartConfigChange}
            onChartThemeChange={onChartThemeChange}
          />
        </div>
      )}

      {/* Footer */}
      <div className="vpg-footer">
        <div className="vpg-footer-left">
          {viewMode === 'grid'
            ? (
                enablePagination
                  ? (
                      <>
                        <span>
                          {((currentPage - 1) * pageSize + 1).toLocaleString()}
                          -
                          {Math.min(currentPage * pageSize, totalSearchedRows).toLocaleString()}
                        </span>
                        <span className="vpg-separator">of</span>
                        <span>{totalSearchedRows.toLocaleString()}</span>
                        {totalSearchedRows !== totalRowCount && (
                          <span className="vpg-filtered-note">
                            (
                            {totalRowCount.toLocaleString()}
                            {' '}
                            total)
                          </span>
                        )}
                      </>
                    )
                  : filteredRowCount === totalRowCount && totalSearchedRows === totalRowCount
                    ? (
                        <span>
                          {totalRowCount.toLocaleString()}
                          {' '}
                          records
                        </span>
                      )
                    : (
                        <>
                          <span className="vpg-filtered-count">{totalSearchedRows.toLocaleString()}</span>
                          <span className="vpg-separator">of</span>
                          <span>{totalRowCount.toLocaleString()}</span>
                          <span className="vpg-separator">records</span>
                        </>
                      )
              )
            : viewMode === 'pivot'
              ? (
                  <>
                    <span className="vpg-pivot-label">Pivot Table</span>
                    <span className="vpg-separator">•</span>
                    <span>
                      {totalRowCount.toLocaleString()}
                      {' '}
                      source records
                    </span>
                  </>
                )
              : (
                  <>
                    <span className="vpg-chart-label">Chart Builder</span>
                    <span className="vpg-separator">•</span>
                    <span>
                      {totalRowCount.toLocaleString()}
                      {' '}
                      records
                    </span>
                  </>
                )}
        </div>

        {/* Pagination controls */}
        {enablePagination && viewMode === 'grid' && totalPages > 1 && (
          <div className="vpg-pagination">
            <button
              className="vpg-page-btn"
              disabled={currentPage === 1}
              onClick={() => setCurrentPage(1)}
            >
              <svg className="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M11 19l-7-7 7-7m8 14l-7-7 7-7"
                />
              </svg>
            </button>
            <button
              className="vpg-page-btn"
              disabled={currentPage === 1}
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
            >
              <svg className="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 19l-7-7 7-7"
                />
              </svg>
            </button>
            <span className="vpg-page-info">
              Page
              {' '}
              {currentPage}
              {' '}
              of
              {' '}
              {totalPages}
            </span>
            <button
              className="vpg-page-btn"
              disabled={currentPage === totalPages}
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            >
              <svg className="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </button>
            <button
              className="vpg-page-btn"
              disabled={currentPage === totalPages}
              onClick={() => setCurrentPage(totalPages)}
            >
              <svg className="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M13 5l7 7-7 7M5 5l7 7-7 7"
                />
              </svg>
            </button>
          </div>
        )}

        {viewMode === 'grid' && selectionStats && selectionStats.count > 1 && (
          <div className="vpg-selection-stats">
            <span className="vpg-stat">
              <span className="vpg-stat-label">Count:</span>
              <span className="vpg-stat-value">{selectionStats.count}</span>
            </span>
            {selectionStats.numericCount > 0 && (
              <>
                <span className="vpg-stat-divider">|</span>
                <span className="vpg-stat">
                  <span className="vpg-stat-label">Sum:</span>
                  <span className="vpg-stat-value">{formatStatValue(selectionStats.sum)}</span>
                </span>
                <span className="vpg-stat-divider">|</span>
                <span className="vpg-stat">
                  <span className="vpg-stat-label">Avg:</span>
                  <span className="vpg-stat-value">{formatStatValue(selectionStats.avg)}</span>
                </span>
              </>
            )}
          </div>
        )}

        <div className="vpg-footer-right">
          {isDemo
            ? (
                <div className="vpg-demo-banner">
                  <span className="vpg-demo-badge">DEMO</span>
                  <span>Pro features enabled</span>
                  <a href="https://tiny-pivot.com/pricing?product=ui" target="_blank" rel="noopener noreferrer">
                    Get License →
                  </a>
                </div>
              )
            : showWatermark
              ? (
                  <span className="vpg-watermark-inline">
                    <a href="https://tiny-pivot.com" target="_blank" rel="noopener noreferrer">
                      <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="3" width="7" height="7" />
                        <rect x="14" y="3" width="7" height="7" />
                        <rect x="14" y="14" width="7" height="7" />
                        <rect x="3" y="14" width="7" height="7" />
                      </svg>
                      Powered by TinyPivot
                    </a>
                  </span>
                )
              : null}
        </div>
      </div>

      {/* Vertical Resize Handle */}
      {enableVerticalResize && (
        <div className="vpg-vertical-resize-handle" onMouseDown={startVerticalResize}>
          <div className="vpg-resize-grip">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </div>
      )}

      {/* Filter Dropdown Portal */}
      {activeFilterColumn && typeof document !== 'undefined'
        && createPortal(
          <div
            className="vpg-filter-portal"
            style={{
              position: 'fixed',
              top: `${filterDropdownPosition.top}px`,
              left: `${filterDropdownPosition.left}px`,
              maxHeight: `${filterDropdownPosition.maxHeight}px`,
              zIndex: 9999,
            }}
          >
            <ColumnFilter
              columnId={activeFilterColumn}
              columnName={activeFilterColumn}
              stats={getColumnStats(activeFilterColumn)}
              selectedValues={getColumnFilterValues(activeFilterColumn)}
              sortDirection={getSortDirection(activeFilterColumn)}
              numericRange={getNumericRangeFilter(activeFilterColumn)}
              dateRange={getDateRangeFilter(activeFilterColumn)}
              numberFormat={numberFormat}
              dateFormat={dateFormat}
              onFilter={values => handleFilter(activeFilterColumn, values)}
              onRangeFilter={range => handleRangeFilter(activeFilterColumn, range)}
              onDateRangeFilter={range => handleDateRangeFilter(activeFilterColumn, range)}
              onSort={dir => handleSort(activeFilterColumn, dir)}
              onClose={closeFilterDropdown}
            />
          </div>,
          document.body,
        )}
    </div>
  )
}
