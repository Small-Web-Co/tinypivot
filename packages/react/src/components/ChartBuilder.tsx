import type {
  ChartAggregation,
  ChartConfig,
  ChartField,
  ChartFieldInfo,
  ChartMarkers,
  ChartSortOrder,
  ChartThemePreset,
  ChartType,
  ChartValueTransform,
  ResolvedTheme,
} from '@smallwebco/tinypivot-core'
import type { D3ChartSpec } from '@smallwebco/tinypivot-core/d3'
/**
 * TinyPivot React - Chart Builder Component
 * Drag-and-drop chart configuration with ApexCharts rendering
 */
import type { ApexOptions } from 'apexcharts'
import {
  analyzeFieldsForChart,
  CHART_AGGREGATIONS,
  CHART_FONT_SANS,
  CHART_MARKER_OPTIONS,
  CHART_THEME_PRESETS,
  CHART_TYPES,
  chartGlowApplies,
  chartMarkers,
  chartPatternFill,
  computeCategoryAxisLayout,
  createDefaultChartConfig,
  extractSeriesYValues,
  formatCategoryAxisLabel,
  formatChartValue,
  formatCompactChartValue,
  formatFieldLabel,
  getChartGuidance,
  getChartLook,
  getChartThemeColors,
  getChartTypeInfo,
  getChartZoneLabels,
  getD3ChartTheme,
  groupChartTypesByCategory,
  inferChartValueFormat,
  isChartConfigValid,
  isD3ChartConfig,
  isModernTheme,
  processChartData,
  processChartDataForHeatmap,
  processChartDataForPie,
  processChartDataForScatter,
  resolveChartPercentScale,
  resolveChartSortOrder,
  resolveChartTheme,
  shouldStartYAxisAtZero,
} from '@smallwebco/tinypivot-core'
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { D3Chart } from './D3Chart'

const CHART_THEME_LIST = Object.entries(CHART_THEME_PRESETS) as Array<[ChartThemePreset, (typeof CHART_THEME_PRESETS)[ChartThemePreset]]>

/** Pattern fills are assigned per series index; this covers any realistic series count. */
const MAX_PATTERNED_SERIES = 12

const SORT_CYCLE: Array<{ value: ChartSortOrder, label: string, title: string }> = [
  { value: 'value-desc', label: '↓ Desc', title: 'Sorted highest to lowest value — click to switch to ascending' },
  { value: 'value-asc', label: '↑ Asc', title: 'Sorted lowest to highest value — click to switch to A–Z' },
  { value: 'label-asc', label: 'A–Z', title: 'Sorted alphabetically / chronologically — click to follow Data Grid sort' },
  { value: 'data', label: 'Grid', title: 'Following Data Grid sort order — click to switch to descending' },
]

// Lazy load ApexCharts to avoid SSR issues (window not defined in Node.js)
const Chart = React.lazy(() => import('react-apexcharts'))

/** ChartConfig keys a drop zone can hold. */
type ZoneKey = 'xAxis' | 'yAxis' | 'seriesField' | 'colorField' | 'sizeField' | 'targetField'

function getApexChartType(type: ChartType) {
  return getChartTypeInfo(type)?.apexType ?? 'bar'
}

/** Configs from the MCP server carry field names only; show a readable label either way. */
function zoneFieldLabel(field?: ChartField): string {
  return field ? field.label || formatFieldLabel(field.field) : ''
}

function getChartIcon(type: ChartType): string {
  return (getChartTypeInfo(type) ?? CHART_TYPES[0]).icon
}

interface ChartBuilderProps {
  data: Record<string, unknown>[]
  theme?: ResolvedTheme
  chartTheme?: ChartThemePreset
  fieldRoleOverrides?: Record<string, import('@smallwebco/tinypivot-core').FieldRole>
  initialConfig?: Partial<ChartConfig>
  onConfigChange?: (config: ChartConfig) => void
  onChartThemeChange?: (preset: ChartThemePreset) => void
}

function mergeChartConfig(partial?: Partial<ChartConfig>): ChartConfig {
  const defaults = createDefaultChartConfig()
  if (!partial)
    return defaults
  return {
    ...defaults,
    ...partial,
    options: {
      ...defaults.options,
      ...(partial.options ?? {}),
    },
  }
}

function resolveFieldCase(field: ChartField | undefined, colMap: Map<string, string>): ChartField | undefined {
  if (!field)
    return undefined
  const matched = colMap.get(field.field.toLowerCase())
  return matched && matched !== field.field ? { ...field, field: matched } : field
}

/**
 * Aligns a chart config to the live dataset's columns (case-insensitive for Snowflake/SQL UPPERCASE)
 * and falls back to sensible default X/Y columns when switching to a brand-new dataset without a matching config.
 */
function reconcileChartConfigWithData(
  config: ChartConfig,
  data: Record<string, unknown>[],
  dimensions: ChartFieldInfo[],
  measures: ChartFieldInfo[],
): ChartConfig {
  if (data.length === 0)
    return config
  const colMap = new Map<string, string>()
  for (const key of Object.keys(data[0] ?? {}))
    colMap.set(key.toLowerCase(), key)
  if (colMap.size === 0)
    return config

  let xAxis = resolveFieldCase(config.xAxis, colMap)
  let yAxis = resolveFieldCase(config.yAxis, colMap)
  let seriesField = resolveFieldCase(config.seriesField, colMap)
  let sizeField = resolveFieldCase(config.sizeField, colMap)
  let colorField = resolveFieldCase(config.colorField, colMap)
  let targetField = resolveFieldCase(config.targetField, colMap)
  let facetField = resolveFieldCase(config.facetField, colMap)

  if (xAxis && !colMap.has(xAxis.field.toLowerCase()))
    xAxis = undefined
  if (yAxis && !colMap.has(yAxis.field.toLowerCase()))
    yAxis = undefined
  if (seriesField && !colMap.has(seriesField.field.toLowerCase()))
    seriesField = undefined
  if (sizeField && !colMap.has(sizeField.field.toLowerCase()))
    sizeField = undefined
  if (colorField && !colMap.has(colorField.field.toLowerCase()))
    colorField = undefined
  if (targetField && !colMap.has(targetField.field.toLowerCase()))
    targetField = undefined
  if (facetField && !colMap.has(facetField.field.toLowerCase()))
    facetField = undefined

  // Auto-populate sensible defaults if the current config has no valid X/Y for this dataset
  if (!xAxis && dimensions[0])
    xAxis = { field: dimensions[0].field, label: dimensions[0].label, role: dimensions[0].role }
  if (!yAxis && measures[0])
    yAxis = { field: measures[0].field, label: measures[0].label, role: 'measure', aggregation: 'sum' }

  if (
    xAxis === config.xAxis
    && yAxis === config.yAxis
    && seriesField === config.seriesField
    && sizeField === config.sizeField
    && colorField === config.colorField
    && targetField === config.targetField
    && facetField === config.facetField
  ) {
    return config
  }
  return { ...config, xAxis, yAxis, seriesField, sizeField, colorField, targetField, facetField }
}

export function ChartBuilder({
  data,
  theme = 'light',
  chartTheme,
  fieldRoleOverrides,
  initialConfig,
  onConfigChange,
  onChartThemeChange,
}: ChartBuilderProps) {
  // Chart configuration state
  const [rawChartConfig, setChartConfig] = useState<ChartConfig>(() => mergeChartConfig(initialConfig))
  // Null until a preset is chosen, so the default keeps following the grid theme.
  const [localChartTheme, setLocalChartTheme] = useState<ChartThemePreset | null>(
    () => chartTheme ?? initialConfig?.options?.chartTheme ?? null,
  )

  useEffect(() => {
    setChartConfig(mergeChartConfig(initialConfig))
  }, [initialConfig])

  useEffect(() => {
    if (chartTheme) {
      setLocalChartTheme(chartTheme)
    }
  }, [chartTheme])

  const activeChartTheme: ChartThemePreset = resolveChartTheme(theme, chartTheme ?? localChartTheme)

  const selectChartTheme = useCallback((preset: ChartThemePreset) => {
    setLocalChartTheme(preset)
    setChartConfig((prev) => {
      const next: ChartConfig = {
        ...prev,
        options: {
          ...prev.options,
          chartTheme: preset,
        },
      }
      onConfigChange?.(next)
      return next
    })
    onChartThemeChange?.(preset)
  }, [onChartThemeChange, onConfigChange])

  // Drag state
  const [draggingField, setDraggingField] = useState<ChartFieldInfo | null>(null)
  const [draggingSourceZone, setDraggingSourceZone] = useState<ZoneKey | null>(null)
  const [dragOverZone, setDragOverZone] = useState<ZoneKey | null>(null)
  const [typeMenuOpen, setTypeMenuOpen] = useState(false)
  const [typeQuery, setTypeQuery] = useState('')
  const typePickerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!typeMenuOpen)
      return
    const onPointerDown = (e: MouseEvent) => {
      if (typePickerRef.current && !typePickerRef.current.contains(e.target as Node))
        setTypeMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        setTypeMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [typeMenuOpen])

  const groupedChartTypes = useMemo(() => groupChartTypesByCategory(typeQuery), [typeQuery])

  // Field analysis (applies consumer overrides when provided)
  const fieldInfos = useMemo(() => analyzeFieldsForChart(data, fieldRoleOverrides), [data, fieldRoleOverrides])

  // Separate fields by role
  const dimensions = useMemo(
    () => fieldInfos.filter(f => f.role === 'dimension' || f.role === 'temporal'),
    [fieldInfos],
  )
  const measures = useMemo(
    () => fieldInfos.filter(f => f.role === 'measure'),
    [fieldInfos],
  )

  // Always reconcile config against the active dataset (handles Snowflake UPPERCASE & fresh datasets without chartConfig)
  const chartConfig = useMemo(
    () => reconcileChartConfigWithData(rawChartConfig, data, dimensions, measures),
    [rawChartConfig, data, dimensions, measures],
  )

  // Current guidance message
  const guidance = useMemo(() => getChartGuidance(chartConfig), [chartConfig])

  // Check if chart is ready to render
  const chartIsValid = useMemo(() => isChartConfigValid(chartConfig), [chartConfig])

  // Get currently selected chart type info
  const selectedChartType = useMemo(
    () => CHART_TYPES.find(ct => ct.type === chartConfig.type),
    [chartConfig.type],
  )

  // Check if scatter/bubble needs numeric fields
  const isScatterType = chartConfig.type === 'scatter' || chartConfig.type === 'bubble'

  // Drop-zone labels and slots come from the chart type registry
  const zoneLabels = useMemo(() => getChartZoneLabels(chartConfig.type), [chartConfig.type])
  const isD3Type = isD3ChartConfig(chartConfig)

  // X and Y always; then the type's optional grouping and numeric zones
  const dropZones = useMemo(() => {
    const zones: Array<{ key: ZoneKey, label: string, placeholder: string, optional: boolean, showAggregation: boolean }> = [
      { key: 'xAxis', label: zoneLabels.xAxis, placeholder: zoneLabels.xAxisPlaceholder, optional: false, showAggregation: isScatterType },
      { key: 'yAxis', label: zoneLabels.yAxis, placeholder: zoneLabels.yAxisPlaceholder, optional: false, showAggregation: chartConfig.type !== 'heatmap' },
    ]
    if (zoneLabels.extra)
      zones.push({ key: zoneLabels.extra.slot, label: zoneLabels.extra.label, placeholder: zoneLabels.extra.placeholder, optional: true, showAggregation: zoneLabels.extra.slot === 'colorField' })
    if (zoneLabels.size)
      zones.push({ key: zoneLabels.size.slot, label: zoneLabels.size.label, placeholder: zoneLabels.size.placeholder, optional: true, showAggregation: true })
    return zones
  }, [zoneLabels, isScatterType, chartConfig.type])

  // Drag handlers
  const handleDragStart = useCallback((field: ChartFieldInfo, event: React.DragEvent) => {
    setDraggingField(field)
    setDraggingSourceZone(null)
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copyMove'
      event.dataTransfer.setData('text/plain', field.field)
    }
  }, [])

  const handleZoneDragStart = useCallback((zone: ZoneKey, event: React.DragEvent) => {
    const placed = chartConfig[zone]
    if (!placed)
      return
    const info: ChartFieldInfo = fieldInfos.find(f => f.field === placed.field) ?? {
      field: placed.field,
      label: placed.label || placed.field,
      role: placed.role,
      dataType: placed.role === 'measure' ? 'number' : placed.role === 'temporal' ? 'date' : 'string',
      uniqueCount: 0,
      sampleValues: [],
    }
    setDraggingField(info)
    setDraggingSourceZone(zone)
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', placed.field)
    }
  }, [chartConfig, fieldInfos])

  const handleDragEnd = useCallback(() => {
    setDraggingField(null)
    setDraggingSourceZone(null)
    setDragOverZone(null)
  }, [])

  const handleDragOver = useCallback((zone: ZoneKey, event: React.DragEvent) => {
    event.preventDefault()
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = draggingSourceZone ? 'move' : 'copy'
    setDragOverZone(zone)
  }, [draggingSourceZone])

  const handleDragLeave = useCallback(() => {
    setDragOverZone(null)
  }, [])

  const handleDrop = useCallback((zone: ZoneKey, event: React.DragEvent) => {
    event.preventDefault()
    setDragOverZone(null)

    const sourceZone = draggingSourceZone
    const fallbackName = event.dataTransfer?.getData('text/plain')
    const field = draggingField ?? (fallbackName ? fieldInfos.find(f => f.field === fallbackName) ?? null : null)

    setDraggingField(null)
    setDraggingSourceZone(null)

    if (!field)
      return
    if (sourceZone === zone)
      return

    if (sourceZone) {
      const sourcePlaced = chartConfig[sourceZone]
      if (!sourcePlaced)
        return
      const targetPlaced = chartConfig[zone]
      const movedField: ChartField = {
        ...sourcePlaced,
        aggregation: sourcePlaced.role === 'measure' ? (sourcePlaced.aggregation ?? 'sum') : undefined,
      }
      const newConfig: ChartConfig = {
        ...chartConfig,
        [zone]: movedField,
        [sourceZone]: targetPlaced,
      }
      setChartConfig(newConfig)
      onConfigChange?.(newConfig)
      return
    }

    const chartField: ChartField = {
      field: field.field,
      label: field.label,
      role: field.role,
      aggregation: field.role === 'measure' ? 'sum' as ChartAggregation : undefined,
    }
    const newConfig: ChartConfig = { ...chartConfig, [zone]: chartField }
    setChartConfig(newConfig)
    onConfigChange?.(newConfig)
  }, [chartConfig, draggingField, draggingSourceZone, fieldInfos, onConfigChange])

  const handleFieldsPanelDragOver = useCallback((event: React.DragEvent) => {
    if (!draggingSourceZone)
      return
    event.preventDefault()
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = 'move'
  }, [draggingSourceZone])

  const handleFieldsPanelDrop = useCallback((event: React.DragEvent) => {
    if (!draggingSourceZone)
      return
    event.preventDefault()
    const newConfig: ChartConfig = { ...chartConfig, [draggingSourceZone]: undefined }
    setChartConfig(newConfig)
    onConfigChange?.(newConfig)
    setDraggingField(null)
    setDraggingSourceZone(null)
    setDragOverZone(null)
  }, [chartConfig, draggingSourceZone, onConfigChange])

  const removeField = useCallback((zone: ZoneKey) => {
    const newConfig: ChartConfig = { ...chartConfig, [zone]: undefined }
    setChartConfig(newConfig)
    onConfigChange?.(newConfig)
  }, [chartConfig, onConfigChange])

  const selectChartType = useCallback((type: ChartType) => {
    const newConfig = { ...chartConfig, type }
    setChartConfig(newConfig)
    onConfigChange?.(newConfig)
  }, [chartConfig, onConfigChange])

  const updateAggregation = useCallback((zone: ZoneKey, aggregation: ChartAggregation) => {
    const field = chartConfig[zone]
    if (!field)
      return
    const newConfig: ChartConfig = { ...chartConfig, [zone]: { ...field, aggregation } }
    setChartConfig(newConfig)
    onConfigChange?.(newConfig)
  }, [chartConfig, onConfigChange])

  // Chart options — high-craft code-style defaults (monospace numerals, subtle dashed hairlines, crisp geometry)
  const updateChartOptions = useCallback((patch: Partial<NonNullable<ChartConfig['options']>>) => {
    setChartConfig((prev) => {
      const next: ChartConfig = { ...prev, options: { ...prev.options, ...patch } }
      onConfigChange?.(next)
      return next
    })
  }, [onConfigChange])

  const processedChartData = useMemo(() => {
    const config = chartConfig
    // D3 types shape their own data inside the lazy renderer
    if (!chartIsValid || isD3Type)
      return { categories: [] as string[], series: [] as ApexAxisChartSeries | ApexNonAxisChartSeries }

    if (config.type === 'pie' || config.type === 'donut') {
      const chartData = processChartDataForPie(data, config)
      return {
        categories: chartData.categories,
        series: chartData.series[0]?.data || [],
      }
    }

    if (config.type === 'scatter' || config.type === 'bubble') {
      const scatterData = processChartDataForScatter(data, config)
      return {
        categories: [] as string[],
        series: scatterData.series,
      }
    }

    if (config.type === 'heatmap') {
      const heatmapData = processChartDataForHeatmap(data, config)
      return {
        categories: [] as string[],
        series: heatmapData.series,
      }
    }

    // Standard charts (bar, stackedBar, line, area, radar)
    return processChartData(data, config)
  }, [data, chartConfig, chartIsValid, isD3Type])

  const activeValueField = chartConfig.type === 'heatmap' ? chartConfig.colorField : chartConfig.yAxis
  const activeValueTransform = (chartConfig.type === 'line' || chartConfig.type === 'area')
    ? (chartConfig.options?.valueTransform ?? 'none')
    : 'none'

  const resolvedValueFormat = useMemo<'number' | 'percent' | 'currency'>(() => {
    if (activeValueTransform === 'pctChange' || activeValueTransform === 'drawdown')
      return 'percent'
    if (activeValueTransform === 'indexed100')
      return 'number'
    return chartConfig.options?.valueFormat
      ?? inferChartValueFormat(activeValueField?.field, chartConfig.options?.title, activeValueField?.aggregation)
  }, [activeValueField?.aggregation, activeValueField?.field, activeValueTransform, chartConfig.options?.title, chartConfig.options?.valueFormat])

  const percentScale = useMemo<1 | 100>(() => {
    if (resolvedValueFormat !== 'percent')
      return 1
    if (activeValueTransform === 'pctChange' || activeValueTransform === 'drawdown')
      return 1
    return resolveChartPercentScale(data, activeValueField?.field, extractSeriesYValues(processedChartData.series))
  }, [activeValueField?.field, activeValueTransform, data, processedChartData.series, resolvedValueFormat])

  const scatterXFormat = useMemo(() => {
    if (chartConfig.type !== 'scatter' && chartConfig.type !== 'bubble')
      return null
    const fmt = inferChartValueFormat(chartConfig.xAxis?.field)
    const scale: 1 | 100 = fmt === 'percent' ? resolveChartPercentScale(data, chartConfig.xAxis?.field) : 1
    return { fmt, scale }
  }, [chartConfig.type, chartConfig.xAxis?.field, data])

  const chartOptions = useMemo<ApexOptions>(() => {
    const config = chartConfig
    const options = config.options || {}
    const activePreset = activeChartTheme ?? options.chartTheme ?? 'code'
    const resolvedColors = options.colors && options.colors.length > 0
      ? options.colors
      : getChartThemeColors(activePreset)
    const monoFont = isModernTheme(activePreset) ? CHART_FONT_SANS : 'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Monaco, Consolas, monospace'
    const sansFont = 'var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif)'
    // Surface colours follow the grid theme; fills, radii, curves and glow follow the chart preset.
    const look = getChartLook(theme, activePreset)
    const isDark = look.isDark
    const mutedColor = look.mutedColor
    const hairlineColor = look.hairlineColor
    const patternFill = chartPatternFill(look, MAX_PATTERNED_SERIES)
    const isLineOrArea = config.type === 'line' || config.type === 'area'
    const isBarLike = config.type === 'bar' || config.type === 'stackedBar'
    const isScatterLike = config.type === 'scatter' || config.type === 'bubble'
    const isStacked = config.type === 'stackedBar' || (Boolean(options.stacked) && ['bar', 'area'].includes(config.type))
    const prefersReducedMotion = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const animationsEnabled = (options.animated ?? true) && !prefersReducedMotion

    const baseOptions: ApexOptions = {
      chart: {
        type: getApexChartType(config.type),
        stacked: isStacked,
        background: 'transparent',
        foreColor: look.foreColor,
        zoom: {
          enabled: false,
          allowMouseWheelZoom: false,
        },
        selection: {
          enabled: false,
        },
        toolbar: {
          show: true,
          tools: {
            download: true,
            selection: false,
            zoom: false,
            zoomin: false,
            zoomout: false,
            pan: false,
            reset: false,
          },
          export: {
            csv: { filename: 'chart-data' },
            svg: { filename: 'chart' },
            png: { filename: 'chart' },
          },
        },
        animations: {
          enabled: animationsEnabled,
          speed: isLineOrArea ? 560 : isBarLike ? 520 : 480,
          animateGradually: {
            enabled: animationsEnabled,
            delay: isBarLike ? 48 : isLineOrArea ? 65 : 55,
          },
          dynamicAnimation: {
            enabled: animationsEnabled,
            speed: 320,
          },
        },
        dropShadow: look.glow && chartGlowApplies(look, config.type)
          ? {
              enabled: true,
              top: look.glow.lineOnly ? 4 : 0,
              left: 0,
              blur: look.glow.blur,
              opacity: look.glow.opacity,
              color: resolvedColors[0],
            }
          : { enabled: false },
        fontFamily: sansFont,
      },
      colors: resolvedColors,
      theme: {
        mode: isDark ? 'dark' : 'light',
      },
      grid: {
        show: options.showGrid ?? true,
        borderColor: hairlineColor,
        strokeDashArray: look.gridDash,
        xaxis: { lines: { show: isScatterLike } },
        yaxis: { lines: { show: true } },
        padding: { top: 4, right: isScatterLike ? 28 : 12, bottom: 10, left: 6 },
      },
      legend: {
        show: options.showLegend ?? true,
        showForSingleSeries: true,
        position: options.legendPosition || 'top',
        horizontalAlign: 'left',
        fontFamily: monoFont,
        fontSize: '11px',
        markers: {
          size: 5,
          shape: 'square',
          strokeWidth: 0,
          offsetX: -4,
        },
        itemMargin: { horizontal: 12, vertical: 4 },
      },
      dataLabels: {
        enabled: options.showDataLabels ?? false,
        style: {
          fontFamily: monoFont,
          fontSize: '11px',
          fontWeight: 500,
        },
        formatter: (val: unknown) => {
          if (isStacked && val === 0)
            return ''
          if (config.type === 'pie' || config.type === 'donut') {
            return typeof val === 'number' ? formatChartValue(val, 'percent', options.decimals, 1) : String(val ?? '')
          }
          return typeof val === 'number' && resolvedValueFormat !== 'percent' && Math.abs(val) >= 1000
            ? formatCompactChartValue(val, resolvedValueFormat, percentScale)
            : formatChartValue(val, resolvedValueFormat, options.decimals, percentScale)
        },
      },
      tooltip: {
        theme: isDark ? 'dark' : 'light',
        ...(isStacked ? { shared: true, intersect: false } : {}),
        style: {
          fontSize: '12px',
          fontFamily: monoFont,
        },
        cssClass: isDark ? '' : 'apexcharts-tooltip-light',
        marker: { show: true },
        ...(scatterXFormat
          ? {
              x: {
                formatter: (val: number) => (
                  Number.isFinite(val)
                    ? formatChartValue(val, scatterXFormat.fmt, options.decimals, scatterXFormat.scale)
                    : String(val ?? '')
                ),
              },
            }
          : {}),
        y: {
          formatter: (val: number) => formatChartValue(val, resolvedValueFormat, options.decimals, percentScale),
        },
      },
      stroke: {
        curve: look.curve,
        width: config.type === 'line' ? look.lineWidth : config.type === 'area' ? 2 : isBarLike ? look.markStrokeWidth : 1.5,
        ...(config.type === 'pie' || config.type === 'donut'
          ? { colors: [look.surfaceColor] }
          : isBarLike
            ? { colors: [look.markStrokeWidth > 0 ? look.foreColor : 'transparent'] }
            : {}),
        ...(isLineOrArea && look.lineDashes.length > 0 ? { dashArray: look.lineDashes } : {}),
      },
      fill: patternFill && config.type !== 'line' && config.type !== 'scatter'
        ? {
            type: patternFill.types,
            opacity: 1,
            pattern: { style: patternFill.styles, width: 6, height: 6, strokeWidth: 2 },
          }
        : config.type === 'area'
          ? {
              type: 'gradient',
              gradient: {
                shadeIntensity: 1,
                opacityFrom: look.areaOpacityFrom,
                opacityTo: 0.02,
                stops: [0, 95, 100],
              },
            }
          : {
              opacity: isStacked ? 1 : isBarLike ? look.barOpacity : 1,
            },
      ...(isBarLike
        ? {
            plotOptions: {
              bar: {
                borderRadius: look.barRadius,
                borderRadiusApplication: 'end',
                borderRadiusWhenStacked: 'last',
                columnWidth: '54%',
              },
            },
          }
        : {}),
      states: {
        hover: {
          filter: { type: 'lighten' },
        },
      },
    }

    // Add axis titles with monospace tabular numerals
    if (config.xAxis) {
      baseOptions.xaxis = {
        ...baseOptions.xaxis,
        ...(isScatterLike ? { type: 'numeric' as const, tickAmount: 5 } : {}),
        axisBorder: { show: true, color: hairlineColor },
        axisTicks: { show: false },
        title: {
          text: options.xAxisTitle || config.xAxis.label,
          style: {
            color: mutedColor,
            fontSize: '11px',
            fontWeight: 600,
            fontFamily: monoFont,
          },
        },
        labels: {
          hideOverlappingLabels: true,
          trim: true,
          maxHeight: 84,
          style: {
            colors: mutedColor,
            fontSize: '11px',
            fontFamily: monoFont,
          },
          ...(scatterXFormat
            ? {
                formatter: (val: string) => {
                  const num = Number(val)
                  if (!Number.isFinite(num))
                    return val
                  return scatterXFormat.fmt !== 'percent' && Math.abs(num) >= 1000
                    ? formatCompactChartValue(num, scatterXFormat.fmt, scatterXFormat.scale)
                    : formatChartValue(num, scatterXFormat.fmt, options.decimals, scatterXFormat.scale)
                },
              }
            : {}),
        },
      }
    }

    if (config.yAxis && !['pie', 'donut', 'radar'].includes(config.type)) {
      baseOptions.yaxis = {
        tickAmount: config.type === 'heatmap' ? undefined : 5,
        title: {
          text: options.yAxisTitle || config.yAxis.label,
          style: {
            color: mutedColor,
            fontSize: '11px',
            fontWeight: 600,
            fontFamily: monoFont,
          },
        },
        labels: {
          maxWidth: 110,
          style: {
            colors: mutedColor,
            fontSize: '11px',
            fontFamily: monoFont,
          },
          formatter: (val: number) => (
            resolvedValueFormat !== 'percent' && Math.abs(val) >= 1000
              ? formatCompactChartValue(val, resolvedValueFormat, percentScale)
              : formatChartValue(val, resolvedValueFormat, options.decimals, percentScale)
          ),
        },
      }
    }

    // Chart title
    if (options.title) {
      baseOptions.title = {
        text: options.title,
        align: 'left',
        margin: 8,
        style: {
          fontSize: '14px',
          fontWeight: '600',
          fontFamily: sansFont,
          color: look.titleColor,
        },
      }
    }

    // Pie/Donut specific
    if (config.type === 'pie' || config.type === 'donut') {
      baseOptions.plotOptions = {
        pie: {
          donut: {
            size: config.type === 'donut' ? '62%' : '0%',
            labels: {
              show: config.type === 'donut',
              value: {
                fontFamily: monoFont,
                fontWeight: 700,
                formatter: (val: string) => {
                  const num = Number(val)
                  return Number.isFinite(num)
                    ? formatChartValue(num, resolvedValueFormat, options.decimals, percentScale)
                    : val
                },
              },
              total: {
                show: true,
                label: 'TOTAL',
                fontFamily: monoFont,
                fontSize: '11px',
                formatter: (w) => {
                  const total = w.globals.seriesTotals.reduce((a: number, b: number) => a + b, 0)
                  return formatChartValue(total, resolvedValueFormat, options.decimals, percentScale)
                },
              },
            },
          },
        },
      }
    }

    // Radar specific
    if (config.type === 'radar') {
      baseOptions.plotOptions = {
        radar: {
          polygons: {
            strokeColors: hairlineColor,
            fill: { colors: look.radarFill },
          },
        },
      }
    }

    return baseOptions
  }, [chartConfig, theme, activeChartTheme, resolvedValueFormat, percentScale, scatterXFormat])

  const d3Spec = useMemo<D3ChartSpec | null>(() => {
    if (!isD3Type)
      return null
    const look = getChartLook(theme, activeChartTheme)
    return {
      config: chartConfig,
      data,
      theme: getD3ChartTheme(look, activeChartTheme, chartConfig.options?.colors),
      animate: chartConfig.options?.animated ?? true,
    }
  }, [isD3Type, chartConfig, data, theme, activeChartTheme])

  const chartSeries = processedChartData.series
  const chartLabels = processedChartData.categories

  const activeSortOrder: ChartSortOrder = useMemo(
    () => resolveChartSortOrder(chartConfig, chartLabels),
    [chartConfig, chartLabels],
  )
  const activeSortMeta = SORT_CYCLE.find(s => s.value === activeSortOrder) ?? SORT_CYCLE[0]

  // Update xaxis categories in options
  const chartOptionsWithCategories = useMemo<ApexOptions>(() => {
    const options = { ...chartOptions }
    const config = chartConfig
    let markerPointCount = chartLabels.length
    if (config.type === 'scatter' && Array.isArray(chartSeries)) {
      markerPointCount = 0
      for (const s of chartSeries) {
        if (typeof s === 'object' && s && 'data' in s && Array.isArray(s.data))
          markerPointCount += s.data.length
      }
    }
    options.markers = chartMarkers(config.type, markerPointCount, config.options?.markers, getChartLook(theme, activeChartTheme ?? config.options?.chartTheme ?? 'code').surfaceColor)

    // Heatmap, scatter, bubble have x values in data itself
    if (!['pie', 'donut', 'scatter', 'bubble', 'heatmap'].includes(config.type)) {
      const axisLayout = computeCategoryAxisLayout(chartLabels)
      options.xaxis = {
        ...options.xaxis,
        categories: chartLabels,
        ...(axisLayout.tickAmount !== undefined ? { tickAmount: axisLayout.tickAmount } : {}),
        labels: {
          ...options.xaxis?.labels,
          rotate: axisLayout.rotate,
          rotateAlways: axisLayout.rotateAlways,
          hideOverlappingLabels: axisLayout.hideOverlappingLabels,
          trim: axisLayout.trim,
          ...(axisLayout.minHeight !== undefined ? { minHeight: axisLayout.minHeight } : {}),
          maxHeight: axisLayout.maxHeight,
          ...(axisLayout.maxLabelChars !== undefined
            ? { formatter: (val: string) => formatCategoryAxisLabel(val, axisLayout.maxLabelChars) }
            : {}),
        },
      }
      if (axisLayout.leftPadding > 6) {
        options.grid = {
          ...options.grid,
          padding: {
            ...options.grid?.padding,
            left: Math.max(options.grid?.padding?.left ?? 6, axisLayout.leftPadding),
          },
        }
      }
      if (axisLayout.maxLabelChars !== undefined) {
        options.tooltip = {
          ...options.tooltip,
          x: {
            ...options.tooltip?.x,
            formatter: (val: number, opts?: { dataPointIndex?: number }) => {
              const idx = opts?.dataPointIndex
              if (typeof idx === 'number' && idx >= 0 && idx < chartLabels.length)
                return chartLabels[idx]
              return String(val ?? '')
            },
          },
        }
      }
    }

    // Best-practice zero baseline on numeric Y-axes unless negative values exist or explicitly disabled
    if (!['pie', 'donut', 'radar', 'heatmap'].includes(config.type) && !Array.isArray(options.yaxis)) {
      const yValues = extractSeriesYValues(chartSeries)
      if (shouldStartYAxisAtZero(yValues, config.options?.startAtZero)) {
        options.yaxis = {
          ...options.yaxis,
          min: 0,
          forceNiceScale: true,
        }
      }
    }

    if (config.type === 'pie' || config.type === 'donut') {
      options.labels = chartLabels
    }

    // Heatmap specific options
    if (config.type === 'heatmap') {
      options.chart = {
        ...options.chart,
        type: 'heatmap',
      }
      options.xaxis = {
        ...options.xaxis,
        type: 'category',
      }
      options.dataLabels = {
        enabled: true,
        style: {
          colors: ['#fff'],
          fontSize: '10px',
        },
        formatter: (val: unknown) => {
          if (val === null || val === undefined)
            return ''
          if (typeof val !== 'number')
            return String(val)
          return formatCompactChartValue(val, resolvedValueFormat, percentScale)
        },
      }
      options.plotOptions = {
        heatmap: {
          shadeIntensity: 0.5,
          radius: 2,
          enableShades: true,
          colorScale: {
            inverse: false,
          },
        },
      }
      // Use primary accent color from the active visual theme preset
      options.colors = [getChartThemeColors(activeChartTheme)[0]]
      // Heatmap color scale is shown on cells; respect explicit user legend toggle
      options.legend = { ...options.legend, show: chartConfig.options?.showLegend === true }
    }

    const neededColors = Math.max(
      16,
      Array.isArray(chartSeries) ? chartSeries.length : 0,
      chartConfig.type === 'pie' || chartConfig.type === 'donut' ? chartLabels.length : 0,
    )
    if ((!chartConfig.options?.colors || chartConfig.options.colors.length === 0) && chartConfig.type !== 'heatmap') {
      options.colors = getChartThemeColors(activeChartTheme, neededColors)
    }

    return options
  }, [chartOptions, chartConfig, chartLabels, chartSeries, activeChartTheme, theme, resolvedValueFormat, percentScale])

  // Emit initial config on mount
  useEffect(() => {
    onConfigChange?.(chartConfig)
    // Only run on mount - intentionally not including dependencies
  }, [])

  return (
    <div className="vpg-chart-builder">
      {/* Chart Type Dropdown Selector */}
      <div className="vpg-chart-type-bar">
        <div ref={typePickerRef} className="vpg-chart-type-picker">
          <button
            type="button"
            className={`vpg-chart-type-trigger ${typeMenuOpen ? 'is-open' : ''}`}
            aria-haspopup="listbox"
            aria-expanded={typeMenuOpen}
            title={selectedChartType?.description ?? 'Choose chart type'}
            onClick={() => {
              setTypeMenuOpen(open => !open)
              setTypeQuery('')
            }}
          >
            <svg className="vpg-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d={getChartIcon(chartConfig.type)} />
            </svg>
            <span className="vpg-chart-type-trigger-label">
              {selectedChartType?.label ?? chartConfig.type}
            </span>
            <svg className="vpg-chart-type-caret" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M3 4.5l3 3 3-3" />
            </svg>
          </button>

          {typeMenuOpen && (
            <div className="vpg-chart-type-menu" role="listbox" aria-label="Chart types">
              <div className="vpg-chart-type-search-wrap">
                <input
                  type="search"
                  className="vpg-chart-type-search"
                  placeholder="Filter chart types..."
                  value={typeQuery}
                  onChange={e => setTypeQuery(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="vpg-chart-type-groups">
                {groupedChartTypes.length === 0
                  ? <p className="vpg-chart-type-empty">No matching chart types</p>
                  : groupedChartTypes.map(group => (
                      <div key={group.category} className="vpg-chart-type-group">
                        <div className="vpg-chart-type-group-label">{group.label}</div>
                        <div className="vpg-chart-type-options">
                          {group.items.map(ct => (
                            <button
                              key={ct.type}
                              type="button"
                              role="option"
                              aria-selected={chartConfig.type === ct.type}
                              className={`vpg-chart-type-option ${chartConfig.type === ct.type ? 'active' : ''}`}
                              title={ct.description}
                              onClick={() => {
                                selectChartType(ct.type)
                                setTypeMenuOpen(false)
                                setTypeQuery('')
                              }}
                            >
                              <svg className="vpg-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d={getChartIcon(ct.type)} />
                              </svg>
                              <span className="vpg-chart-type-option-label">{ct.label.replace(' Chart', '')}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
              </div>
            </div>
          )}
        </div>

        {/* Direct 1-click sort dropdown & theme palette controls */}
        <div className="vpg-chart-theme-strip" role="radiogroup" aria-label="Chart visual theme">
          <select
            className="vpg-chart-theme-swatch"
            aria-label="Sort chart bars"
            title={activeSortMeta.title}
            value={activeSortOrder}
            onChange={e => updateChartOptions({ sortOrder: e.target.value as ChartSortOrder })}
          >
            {SORT_CYCLE.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`vpg-chart-theme-swatch ${(chartConfig.options?.showLegend ?? true) ? 'active' : ''}`}
            aria-pressed={chartConfig.options?.showLegend ?? true}
            title={(chartConfig.options?.showLegend ?? true) ? 'Hide chart legend' : 'Show chart legend'}
            onClick={() => updateChartOptions({ showLegend: !(chartConfig.options?.showLegend ?? true) })}
          >
            Legend
          </button>
          {(chartConfig.type === 'line' || chartConfig.type === 'area') && (
            <>
              <select
                className="vpg-chart-theme-swatch"
                aria-label="Points on the line"
                value={chartConfig.options?.markers ?? 'auto'}
                onChange={e => updateChartOptions({ markers: e.target.value as ChartMarkers })}
              >
                {CHART_MARKER_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              <select
                className="vpg-chart-theme-swatch"
                aria-label="Series scale transform"
                title="Normalize series for relative return or drawdown analysis"
                value={chartConfig.options?.valueTransform ?? 'none'}
                onChange={e => updateChartOptions({ valueTransform: e.target.value as ChartValueTransform })}
              >
                <option value="none">Scale: Raw</option>
                <option value="indexed100">Indexed (100)</option>
                <option value="pctChange">% Change</option>
                <option value="drawdown">Drawdown %</option>
              </select>
            </>
          )}
          {CHART_THEME_LIST.map(([presetId, presetMeta]) => {
            const isActive = activeChartTheme === presetId
            return (
              <button
                key={presetId}
                type="button"
                role="radio"
                aria-checked={isActive}
                className={`vpg-chart-theme-swatch ${isActive ? 'active' : ''}`}
                title={`${presetMeta.label} — ${presetMeta.description}`}
                onClick={() => selectChartTheme(presetId)}
              >
                <span className="vpg-chart-theme-dots" aria-hidden="true">
                  <span className="vpg-chart-theme-dot" style={{ backgroundColor: presetMeta.colors[0] }} />
                  <span className="vpg-chart-theme-dot" style={{ backgroundColor: presetMeta.colors[1] }} />
                </span>
                {isActive && <span className="vpg-chart-theme-name">{presetMeta.label}</span>}
              </button>
            )
          })}
        </div>
      </div>

      <div className="vpg-chart-builder-content">
        {/* Field Lists */}
        <div
          className="vpg-chart-fields-panel"
          onDragOver={handleFieldsPanelDragOver}
          onDrop={handleFieldsPanelDrop}
        >
          <div className="vpg-chart-fields-section">
            <h4 className="vpg-chart-fields-title">
              <svg className="vpg-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M4 6h16M4 12h10M4 18h6" />
              </svg>
              Dimensions
              <span className="vpg-chart-fields-hint">(text/date)</span>
            </h4>
            <div className="vpg-chart-fields-list">
              {dimensions.map(field => (
                <div
                  key={field.field}
                  className="vpg-chart-field-chip vpg-field-dimension"
                  draggable
                  onDragStart={e => handleDragStart(field, e)}
                  onDragEnd={handleDragEnd}
                >
                  <span className="vpg-field-name">{field.label}</span>
                  <span className="vpg-field-type">{field.role === 'temporal' ? 'date' : 'text'}</span>
                </div>
              ))}
              {dimensions.length === 0 && (
                <div className="vpg-chart-fields-empty">
                  No dimension fields detected
                </div>
              )}
            </div>
          </div>

          <div className="vpg-chart-fields-section">
            <h4 className="vpg-chart-fields-title">
              <svg className="vpg-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M16 8v8M12 11v5M8 14v2M4 4v16h16" />
              </svg>
              Measures
              <span className="vpg-chart-fields-hint">(numbers)</span>
            </h4>
            <div className="vpg-chart-fields-list">
              {measures.map(field => (
                <div
                  key={field.field}
                  className="vpg-chart-field-chip vpg-field-measure"
                  draggable
                  onDragStart={e => handleDragStart(field, e)}
                  onDragEnd={handleDragEnd}
                >
                  <span className="vpg-field-name">{field.label}</span>
                  <span className="vpg-field-type">#</span>
                </div>
              ))}
              {measures.length === 0 && (
                <div className="vpg-chart-fields-empty">
                  No numeric fields detected
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Drop Zones */}
        <div className="vpg-chart-config-panel">
          {dropZones.map(zone => (
            <div key={zone.key} className="vpg-chart-drop-zone-wrapper">
              <label className="vpg-chart-zone-label">{zone.label}</label>
              <div
                className={`vpg-chart-drop-zone ${zone.optional ? 'vpg-zone-optional' : ''} ${dragOverZone === zone.key ? 'drag-over' : ''} ${chartConfig[zone.key] ? 'has-field' : ''} ${draggingSourceZone === zone.key ? 'is-dragging' : ''}`}
                draggable={Boolean(chartConfig[zone.key])}
                onDragStart={e => handleZoneDragStart(zone.key, e)}
                onDragEnd={handleDragEnd}
                onDragOver={e => handleDragOver(zone.key, e)}
                onDragLeave={handleDragLeave}
                onDrop={e => handleDrop(zone.key, e)}
              >
                {chartConfig[zone.key]
                  ? (
                      <>
                        <span className="vpg-drag-handle" aria-hidden="true">⋮⋮</span>
                        <span className="vpg-zone-field-name">{zoneFieldLabel(chartConfig[zone.key])}</span>
                        {zone.showAggregation && chartConfig[zone.key]?.role === 'measure' && (
                          <select
                            className="vpg-zone-aggregation"
                            value={chartConfig[zone.key]?.aggregation || 'sum'}
                            onMouseDown={e => e.stopPropagation()}
                            onChange={e => updateAggregation(zone.key, e.target.value as ChartAggregation)}
                          >
                            {CHART_AGGREGATIONS.map(agg => (
                              <option key={agg.value} value={agg.value}>
                                {agg.symbol}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          className="vpg-zone-remove-btn"
                          aria-label={`Remove ${zone.label}`}
                          onMouseDown={e => e.stopPropagation()}
                          onClick={() => removeField(zone.key)}
                        >
                          <svg className="vpg-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </>
                    )
                  : (
                      <span className="vpg-zone-placeholder">{zone.placeholder}</span>
                    )}
              </div>
            </div>
          ))}

          {/* Guidance */}
          <div className="vpg-chart-guidance">
            <svg className="vpg-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <path d="M12 16v-4M12 8h.01" />
            </svg>
            <span>{guidance}</span>
          </div>
        </div>

        {/* Chart Preview */}
        <div className="vpg-chart-preview-panel">
          {chartIsValid
            ? (
                <div className="vpg-chart-container">
                  {d3Spec
                    ? <D3Chart spec={d3Spec} />
                    : (
                        <Suspense fallback={(
                          <div className="vpg-chart-loading">
                            <div className="vpg-chart-spinner" />
                            <span>Loading chart...</span>
                          </div>
                        )}
                        >
                          <Chart
                            key={`${chartConfig.type}-${Boolean(chartOptions.chart?.stacked)}-${Boolean(chartConfig.options?.showLegend ?? true)}-${theme}-${activeChartTheme}-${JSON.stringify(chartConfig.xAxis)}-${JSON.stringify(chartConfig.yAxis)}-${JSON.stringify(chartConfig.seriesField)}`}
                            type={getApexChartType(chartConfig.type)}
                            options={chartOptionsWithCategories}
                            series={chartSeries}
                            height="100%"
                          />
                        </Suspense>
                      )}
                </div>
              )
            : (
                <div className="vpg-chart-empty-state">
                  <svg className="vpg-icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d={getChartIcon(chartConfig.type)} />
                  </svg>
                  <h3>Build your chart</h3>
                  <p>Drag fields from the left panel to configure your visualization</p>
                  <div className="vpg-chart-hint">
                    <strong>{selectedChartType?.label}</strong>
                    :
                    {' '}
                    {selectedChartType?.description}
                  </div>
                </div>
              )}
        </div>
      </div>
    </div>
  )
}
