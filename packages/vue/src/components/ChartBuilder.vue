<script setup lang="ts">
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
 * TinyPivot - Chart Builder Component
 * Drag-and-drop chart configuration; the chart itself is drawn by ChartHost
 */
import {
  analyzeFieldsForChart,
  CHART_AGGREGATIONS,
  CHART_MARKER_OPTIONS,
  CHART_THEME_PRESETS,
  CHART_TYPES,
  createDefaultChartConfig,
  formatFieldLabel,
  getChartGuidance,
  getChartLook,
  getChartTypeInfo,
  getChartZoneLabels,
  getD3ChartTheme,
  groupChartTypesByCategory,
  isChartConfigValid,
  isD3ChartConfig,
  resolveChartSortOrder,
  resolveChartTheme,
} from '@smallwebco/tinypivot-core'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChartHost from './ChartHost.vue'

const props = defineProps<{
  data: Record<string, unknown>[]
  theme?: ResolvedTheme
  chartTheme?: ChartThemePreset
  fieldRoleOverrides?: Record<string, import('@smallwebco/tinypivot-core').FieldRole>
  initialConfig?: Partial<ChartConfig>
}>()

const emit = defineEmits<{
  (e: 'configChange', config: ChartConfig): void
  (e: 'chartThemeChange', preset: ChartThemePreset): void
}>()

const CHART_THEME_LIST = Object.entries(CHART_THEME_PRESETS) as Array<[ChartThemePreset, (typeof CHART_THEME_PRESETS)[ChartThemePreset]]>

const SORT_CYCLE: Array<{ value: ChartSortOrder, label: string, title: string }> = [
  { value: 'value-desc', label: '↓ Desc', title: 'Sorted highest to lowest value — click to switch to ascending' },
  { value: 'value-asc', label: '↑ Asc', title: 'Sorted lowest to highest value — click to switch to A–Z' },
  { value: 'label-asc', label: 'A–Z', title: 'Sorted alphabetically / chronologically — click to follow Data Grid sort' },
  { value: 'data', label: 'Grid', title: 'Following Data Grid sort order — click to switch to descending' },
]

/** ChartConfig keys a drop zone can hold. */
type ZoneKey = 'xAxis' | 'yAxis' | 'seriesField' | 'colorField' | 'sizeField' | 'targetField'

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

// Chart configuration state
const chartConfig = ref<ChartConfig>(mergeChartConfig(props.initialConfig))
// Null until a preset is chosen, so the default keeps following the grid theme.
const localChartTheme = ref<ChartThemePreset | null>(props.chartTheme ?? props.initialConfig?.options?.chartTheme ?? null)

watch(() => props.initialConfig, (next) => {
  if (next) {
    chartConfig.value = mergeChartConfig(next)
  }
}, { deep: true })

watch(() => props.chartTheme, (next) => {
  if (next) {
    localChartTheme.value = next
  }
})

const activeChartTheme = computed<ChartThemePreset>(() => resolveChartTheme(props.theme, props.chartTheme ?? localChartTheme.value))

function selectChartTheme(preset: ChartThemePreset) {
  localChartTheme.value = preset
  chartConfig.value = {
    ...chartConfig.value,
    options: {
      ...chartConfig.value.options,
      chartTheme: preset,
    },
  }
  emit('configChange', chartConfig.value)
  emit('chartThemeChange', preset)
}

function updateChartOptions(patch: Partial<NonNullable<ChartConfig['options']>>) {
  chartConfig.value = {
    ...chartConfig.value,
    options: { ...chartConfig.value.options, ...patch },
  }
  emit('configChange', chartConfig.value)
}

function selectSortOrder(sortOrder: ChartSortOrder) {
  updateChartOptions({ sortOrder })
}

// Field analysis (applies consumer overrides when provided)
const fieldInfos = computed(() => analyzeFieldsForChart(props.data, props.fieldRoleOverrides))

// Separate fields by role
const dimensions = computed(() => fieldInfos.value.filter(f => f.role === 'dimension' || f.role === 'temporal'))
const measures = computed(() => fieldInfos.value.filter(f => f.role === 'measure'))

// Drag state
const draggingField = ref<ChartFieldInfo | null>(null)
const draggingSourceZone = ref<ZoneKey | null>(null)
const dragOverZone = ref<ZoneKey | null>(null)

// UI state
const showChartTypeSelector = ref(false)
const chartTypeQuery = ref('')
const typePickerEl = ref<HTMLElement | null>(null)
const groupedChartTypes = computed(() => groupChartTypesByCategory(chartTypeQuery.value))

function onDocumentPointerDown(e: MouseEvent) {
  if (showChartTypeSelector.value && typePickerEl.value && !typePickerEl.value.contains(e.target as Node))
    showChartTypeSelector.value = false
}

function onDocumentKeyDown(e: KeyboardEvent) {
  if (showChartTypeSelector.value && e.key === 'Escape')
    showChartTypeSelector.value = false
}

function toggleChartTypeMenu() {
  showChartTypeSelector.value = !showChartTypeSelector.value
  chartTypeQuery.value = ''
}

function chooseChartType(type: ChartType) {
  selectChartType(type)
  showChartTypeSelector.value = false
  chartTypeQuery.value = ''
}

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeyDown)
})

// Current guidance message
const guidance = computed(() => getChartGuidance(chartConfig.value))

// Check if chart is ready to render
const chartIsValid = computed(() => isChartConfigValid(chartConfig.value))

// Get currently selected chart type info
const selectedChartType = computed(() =>
  CHART_TYPES.find(ct => ct.type === chartConfig.value.type),
)

// Drop-zone labels and slots come from the chart type registry
const zoneLabels = computed(() => getChartZoneLabels(chartConfig.value.type))
const isScatterType = computed(() => chartConfig.value.type === 'scatter' || chartConfig.value.type === 'bubble')

// X and Y always; then the type's optional grouping and numeric zones
const dropZones = computed(() => {
  const labels = zoneLabels.value
  const zones: Array<{ key: ZoneKey, label: string, placeholder: string, optional: boolean, showAggregation: boolean }> = [
    { key: 'xAxis', label: labels.xAxis, placeholder: labels.xAxisPlaceholder, optional: false, showAggregation: isScatterType.value },
    { key: 'yAxis', label: labels.yAxis, placeholder: labels.yAxisPlaceholder, optional: false, showAggregation: chartConfig.value.type !== 'heatmap' },
  ]
  if (labels.extra)
    zones.push({ key: labels.extra.slot, label: labels.extra.label, placeholder: labels.extra.placeholder, optional: true, showAggregation: labels.extra.slot === 'colorField' })
  if (labels.size)
    zones.push({ key: labels.size.slot, label: labels.size.label, placeholder: labels.size.placeholder, optional: true, showAggregation: true })
  return zones
})

// Drag handlers
function handleDragStart(field: ChartFieldInfo, event: DragEvent) {
  draggingField.value = field
  draggingSourceZone.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('text/plain', field.field)
  }
}

function handleZoneDragStart(zone: ZoneKey, event: DragEvent) {
  const placed = chartConfig.value[zone]
  if (!placed)
    return
  const info: ChartFieldInfo = fieldInfos.value.find(f => f.field === placed.field) ?? {
    field: placed.field,
    label: placed.label || placed.field,
    role: placed.role,
    dataType: placed.role === 'measure' ? 'number' : placed.role === 'temporal' ? 'date' : 'string',
    uniqueCount: 0,
    sampleValues: [],
  }
  draggingField.value = info
  draggingSourceZone.value = zone
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', placed.field)
  }
}

function handleDragEnd() {
  draggingField.value = null
  draggingSourceZone.value = null
  dragOverZone.value = null
}

function handleDragOver(zone: ZoneKey, event: DragEvent) {
  event.preventDefault()
  if (event.dataTransfer)
    event.dataTransfer.dropEffect = draggingSourceZone.value ? 'move' : 'copy'
  dragOverZone.value = zone
}

function handleDragLeave() {
  dragOverZone.value = null
}

function handleDrop(zone: ZoneKey, event: DragEvent) {
  event.preventDefault()
  dragOverZone.value = null

  const sourceZone = draggingSourceZone.value
  const fallbackName = event.dataTransfer?.getData('text/plain')
  const field = draggingField.value ?? (fallbackName ? fieldInfos.value.find(f => f.field === fallbackName) ?? null : null)

  draggingField.value = null
  draggingSourceZone.value = null

  if (!field)
    return
  if (sourceZone === zone)
    return

  if (sourceZone) {
    const sourcePlaced = chartConfig.value[sourceZone]
    if (!sourcePlaced)
      return
    const targetPlaced = chartConfig.value[zone]
    const movedField: ChartField = {
      ...sourcePlaced,
      aggregation: sourcePlaced.role === 'measure' ? (sourcePlaced.aggregation ?? 'sum') : undefined,
    }
    chartConfig.value = {
      ...chartConfig.value,
      [zone]: movedField,
      [sourceZone]: targetPlaced,
    }
    emit('configChange', chartConfig.value)
    return
  }

  const chartField: ChartField = {
    field: field.field,
    label: field.label,
    role: field.role,
    aggregation: field.role === 'measure' ? 'sum' as ChartAggregation : undefined,
  }
  chartConfig.value = { ...chartConfig.value, [zone]: chartField }
  emit('configChange', chartConfig.value)
}

function handleFieldsPanelDragOver(event: DragEvent) {
  if (!draggingSourceZone.value)
    return
  event.preventDefault()
  if (event.dataTransfer)
    event.dataTransfer.dropEffect = 'move'
}

function handleFieldsPanelDrop(event: DragEvent) {
  if (!draggingSourceZone.value)
    return
  event.preventDefault()
  chartConfig.value = { ...chartConfig.value, [draggingSourceZone.value]: undefined }
  emit('configChange', chartConfig.value)
  draggingField.value = null
  draggingSourceZone.value = null
  dragOverZone.value = null
}

function removeField(zone: ZoneKey) {
  chartConfig.value = { ...chartConfig.value, [zone]: undefined }
  emit('configChange', chartConfig.value)
}

function selectChartType(type: ChartType) {
  chartConfig.value = { ...chartConfig.value, type }
  showChartTypeSelector.value = false
  emit('configChange', chartConfig.value)
}

function updateAggregation(zone: ZoneKey, aggregation: ChartAggregation) {
  const field = chartConfig.value[zone]
  if (!field)
    return
  chartConfig.value = { ...chartConfig.value, [zone]: { ...field, aggregation } }
  emit('configChange', chartConfig.value)
}

// Chart rendering
const chartSpec = computed<D3ChartSpec>(() => {
  const look = getChartLook(props.theme, activeChartTheme.value)
  return {
    config: chartConfig.value,
    data: props.data,
    theme: getD3ChartTheme(look, activeChartTheme.value, chartConfig.value.options?.colors),
    animate: chartConfig.value.options?.animated ?? true,
  }
})

const activeSortOrder = computed<ChartSortOrder>(() => {
  const field = chartConfig.value.xAxis?.field
  return resolveChartSortOrder(chartConfig.value, field ? props.data.map(row => String(row[field] ?? '')) : [])
})
const activeSortMeta = computed(() => SORT_CYCLE.find(s => s.value === activeSortOrder.value) ?? SORT_CYCLE[0])

/** Configs from the MCP server carry field names only; show a readable label either way. */
function zoneFieldLabel(field?: ChartField): string {
  return field ? field.label || formatFieldLabel(field.field) : ''
}

function getChartIcon(type: ChartType): string {
  return (getChartTypeInfo(type) ?? CHART_TYPES[0]).icon
}

// Emit initial config & attach dropdown listeners
onMounted(() => {
  emit('configChange', chartConfig.value)
  document.addEventListener('mousedown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeyDown)
})
</script>

<template>
  <div class="vpg-chart-builder">
    <!-- Chart Type Dropdown Selector -->
    <div class="vpg-chart-type-bar">
      <div ref="typePickerEl" class="vpg-chart-type-picker">
        <button
          type="button"
          class="vpg-chart-type-trigger"
          :class="{ 'is-open': showChartTypeSelector }"
          aria-haspopup="listbox"
          :aria-expanded="showChartTypeSelector"
          :title="selectedChartType?.description ?? 'Choose chart type'"
          @click="toggleChartTypeMenu"
        >
          <svg class="vpg-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path :d="getChartIcon(chartConfig.type)" />
          </svg>
          <span class="vpg-chart-type-trigger-label">{{ selectedChartType?.label ?? chartConfig.type }}</span>
          <svg class="vpg-chart-type-caret" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M3 4.5l3 3 3-3" />
          </svg>
        </button>

        <div v-if="showChartTypeSelector" class="vpg-chart-type-menu" role="listbox" aria-label="Chart types">
          <div class="vpg-chart-type-search-wrap">
            <input
              v-model="chartTypeQuery"
              type="search"
              class="vpg-chart-type-search"
              placeholder="Filter chart types..."
              autofocus
            >
          </div>
          <div class="vpg-chart-type-groups">
            <p v-if="groupedChartTypes.length === 0" class="vpg-chart-type-empty">
              No matching chart types
            </p>
            <div v-for="group in groupedChartTypes" :key="group.category" class="vpg-chart-type-group">
              <div class="vpg-chart-type-group-label">
                {{ group.label }}
              </div>
              <div class="vpg-chart-type-options">
                <button
                  v-for="ct in group.items"
                  :key="ct.type"
                  type="button"
                  role="option"
                  :aria-selected="chartConfig.type === ct.type"
                  class="vpg-chart-type-option"
                  :class="{ active: chartConfig.type === ct.type }"
                  :title="ct.description"
                  @click="chooseChartType(ct.type)"
                >
                  <svg class="vpg-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path :d="getChartIcon(ct.type)" />
                  </svg>
                  <span class="vpg-chart-type-option-label">{{ ct.label.replace(' Chart', '') }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Direct 1-click sort dropdown & theme palette controls -->
      <div class="vpg-chart-theme-strip" role="radiogroup" aria-label="Chart visual theme">
        <select
          class="vpg-chart-theme-swatch"
          aria-label="Sort chart bars"
          :title="activeSortMeta.title"
          :value="activeSortOrder"
          @change="selectSortOrder(($event.target as HTMLSelectElement).value as ChartSortOrder)"
        >
          <option v-for="opt in SORT_CYCLE" :key="opt.value" :value="opt.value">
            {{ opt.label }}
          </option>
        </select>
        <select
          v-if="chartConfig.type === 'line' || chartConfig.type === 'area'"
          class="vpg-chart-theme-swatch"
          aria-label="Points on the line"
          :value="chartConfig.options?.markers ?? 'auto'"
          @change="updateChartOptions({ markers: ($event.target as HTMLSelectElement).value as ChartMarkers })"
        >
          <option v-for="opt in CHART_MARKER_OPTIONS" :key="opt.value" :value="opt.value">
            {{ opt.label }}
          </option>
        </select>
        <select
          v-if="chartConfig.type === 'line' || chartConfig.type === 'area'"
          class="vpg-chart-theme-swatch"
          aria-label="Series scale transform"
          title="Normalize series for relative return or drawdown analysis"
          :value="chartConfig.options?.valueTransform ?? 'none'"
          @change="updateChartOptions({ valueTransform: ($event.target as HTMLSelectElement).value as ChartValueTransform })"
        >
          <option value="none">
            Scale: Raw
          </option>
          <option value="indexed100">
            Indexed (100)
          </option>
          <option value="pctChange">
            % Change
          </option>
          <option value="drawdown">
            Drawdown %
          </option>
        </select>
        <button
          type="button"
          class="vpg-chart-theme-swatch"
          :class="{ active: (chartConfig.options?.showLegend ?? true) }"
          :aria-pressed="chartConfig.options?.showLegend ?? true"
          :title="(chartConfig.options?.showLegend ?? true) ? 'Hide chart legend' : 'Show chart legend'"
          @click="updateChartOptions({ showLegend: !(chartConfig.options?.showLegend ?? true) })"
        >
          Legend
        </button>
        <button
          v-for="[presetId, presetMeta] in CHART_THEME_LIST"
          :key="presetId"
          type="button"
          role="radio"
          :aria-checked="activeChartTheme === presetId"
          class="vpg-chart-theme-swatch"
          :class="{ active: activeChartTheme === presetId }"
          :title="`${presetMeta.label} — ${presetMeta.description}`"
          @click="selectChartTheme(presetId)"
        >
          <span class="vpg-chart-theme-dots" aria-hidden="true">
            <span class="vpg-chart-theme-dot" :style="{ backgroundColor: presetMeta.colors[0] }" />
            <span class="vpg-chart-theme-dot" :style="{ backgroundColor: presetMeta.colors[1] }" />
          </span>
          <span v-if="activeChartTheme === presetId" class="vpg-chart-theme-name">{{ presetMeta.label }}</span>
        </button>
      </div>
    </div>

    <div class="vpg-chart-builder-content">
      <!-- Field Lists -->
      <div
        class="vpg-chart-fields-panel"
        @dragover="handleFieldsPanelDragOver"
        @drop="handleFieldsPanelDrop"
      >
        <div class="vpg-chart-fields-section">
          <h4 class="vpg-chart-fields-title">
            <svg class="vpg-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M4 6h16M4 12h10M4 18h6" />
            </svg>
            Dimensions
            <span class="vpg-chart-fields-hint">(text/date)</span>
          </h4>
          <div class="vpg-chart-fields-list">
            <div
              v-for="field in dimensions"
              :key="field.field"
              class="vpg-chart-field-chip vpg-field-dimension"
              draggable="true"
              @dragstart="handleDragStart(field, $event)"
              @dragend="handleDragEnd"
            >
              <span class="vpg-field-name">{{ field.label }}</span>
              <span class="vpg-field-type">{{ field.role === 'temporal' ? 'date' : 'text' }}</span>
            </div>
            <div v-if="dimensions.length === 0" class="vpg-chart-fields-empty">
              No dimension fields detected
            </div>
          </div>
        </div>

        <div class="vpg-chart-fields-section">
          <h4 class="vpg-chart-fields-title">
            <svg class="vpg-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M16 8v8M12 11v5M8 14v2M4 4v16h16" />
            </svg>
            Measures
            <span class="vpg-chart-fields-hint">(numbers)</span>
          </h4>
          <div class="vpg-chart-fields-list">
            <div
              v-for="field in measures"
              :key="field.field"
              class="vpg-chart-field-chip vpg-field-measure"
              draggable="true"
              @dragstart="handleDragStart(field, $event)"
              @dragend="handleDragEnd"
            >
              <span class="vpg-field-name">{{ field.label }}</span>
              <span class="vpg-field-type">#</span>
            </div>
            <div v-if="measures.length === 0" class="vpg-chart-fields-empty">
              No numeric fields detected
            </div>
          </div>
        </div>
      </div>

      <!-- Drop Zones -->
      <div class="vpg-chart-config-panel">
        <div v-for="zone in dropZones" :key="zone.key" class="vpg-chart-drop-zone-wrapper">
          <label class="vpg-chart-zone-label">{{ zone.label }}</label>
          <div
            class="vpg-chart-drop-zone"
            :class="{
              'vpg-zone-optional': zone.optional,
              'drag-over': dragOverZone === zone.key,
              'has-field': chartConfig[zone.key],
              'is-dragging': draggingSourceZone === zone.key,
            }"
            :draggable="Boolean(chartConfig[zone.key])"
            @dragstart="handleZoneDragStart(zone.key, $event)"
            @dragend="handleDragEnd"
            @dragover="handleDragOver(zone.key, $event)"
            @dragleave="handleDragLeave"
            @drop="handleDrop(zone.key, $event)"
          >
            <template v-if="chartConfig[zone.key]">
              <span class="vpg-drag-handle" aria-hidden="true">⋮⋮</span>
              <span class="vpg-zone-field-name">{{ zoneFieldLabel(chartConfig[zone.key]) }}</span>
              <select
                v-if="zone.showAggregation && chartConfig[zone.key]?.role === 'measure'"
                class="vpg-zone-aggregation"
                :value="chartConfig[zone.key]?.aggregation || 'sum'"
                @mousedown.stop
                @change="updateAggregation(zone.key, ($event.target as HTMLSelectElement).value as ChartAggregation)"
              >
                <option v-for="agg in CHART_AGGREGATIONS" :key="agg.value" :value="agg.value">
                  {{ agg.symbol }}
                </option>
              </select>
              <button class="vpg-zone-remove-btn" :aria-label="`Remove ${zone.label}`" @mousedown.stop @click="removeField(zone.key)">
                <svg class="vpg-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </template>
            <template v-else>
              <span class="vpg-zone-placeholder">{{ zone.placeholder }}</span>
            </template>
          </div>
        </div>

        <!-- Guidance -->
        <div class="vpg-chart-guidance">
          <svg class="vpg-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 16v-4M12 8h.01" />
          </svg>
          <span>{{ guidance }}</span>
        </div>
      </div>

      <!-- Chart Preview -->
      <div class="vpg-chart-preview-panel">
        <div v-if="chartIsValid" class="vpg-chart-container">
          <ChartHost :key="isD3ChartConfig(chartConfig) ? 'd3' : 'echarts'" :spec="chartSpec" />
        </div>
        <div v-else class="vpg-chart-empty-state">
          <svg class="vpg-icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path :d="getChartIcon(chartConfig.type)" />
          </svg>
          <h3>Build your chart</h3>
          <p>Drag fields from the left panel to configure your visualization</p>
          <div class="vpg-chart-hint">
            <strong>{{ selectedChartType?.label }}</strong>: {{ selectedChartType?.description }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
