<script setup lang="ts">
import type { AggregationFunction, CalculatedField, PivotValueField } from '@smallwebco/tinypivot-core'
import { AGGREGATION_OPTIONS, getAggregationSymbol } from '@smallwebco/tinypivot-core'
/**
 * Pivot Table Configuration Panel
 * Draggable fields with aggregation selection
 */
import { computed, ref } from 'vue'
import { useLicense } from '../composables/useLicense'
import CalculatedFieldModal from './CalculatedFieldModal.vue'

interface FieldStats {
  field: string
  type: 'string' | 'number' | 'date' | 'boolean' | 'mixed'
  uniqueCount: number
  isNumeric: boolean
}

interface ExtendedFieldStats extends FieldStats {
  isCalculated: boolean
  calcId?: string
  calcName?: string
  calcFormula?: string
}

const props = defineProps<{
  availableFields: FieldStats[]
  rowFields: string[]
  columnFields: string[]
  valueFields: PivotValueField[]
  showRowTotals: boolean
  showColumnTotals: boolean
  calculatedFields?: CalculatedField[]
  theme?: string
  /** Axis value filters: field → excluded values */
  fieldFilters?: Record<string, string[]>
  /** Returns the unique values of a field — enables the axis filter UI */
  getFieldValues?: (field: string) => string[]
}>()

const emit = defineEmits<{
  'update:showRowTotals': [value: boolean]
  'update:showColumnTotals': [value: boolean]
  'clearConfig': []
  'dragStart': [field: string, event: DragEvent]
  'dragEnd': []
  'updateAggregation': [field: string, oldAgg: AggregationFunction, newAgg: AggregationFunction]
  'addRowField': [field: string]
  'removeRowField': [field: string]
  'addColumnField': [field: string]
  'removeColumnField': [field: string]
  'addValueField': [field: string, aggregation: AggregationFunction]
  'removeValueField': [field: string, aggregation: AggregationFunction]
  'addCalculatedField': [field: CalculatedField]
  'removeCalculatedField': [id: string]
  'updateCalculatedField': [field: CalculatedField]
  'updateFieldFilter': [field: string, excludedValues: string[]]
}>()

const { canUseAdvancedAggregations } = useLicense()

// Use aggregation options from core
const aggregationOptions = AGGREGATION_OPTIONS

// Check if an aggregation requires Pro (everything except sum)
function aggregationRequiresPro(agg: AggregationFunction): boolean {
  return agg !== 'sum'
}

// Check if an aggregation is available based on license
function isAggregationAvailable(agg: AggregationFunction): boolean {
  return !aggregationRequiresPro(agg) || canUseAdvancedAggregations.value
}

// Calculated field modal state
const showCalcModal = ref(false)
const editingCalcField = ref<CalculatedField | null>(null)

// Get only numeric field names for calculated field formulas
const numericFieldNames = computed(() =>
  props.availableFields
    .filter(f => f.isNumeric)
    .map(f => f.field),
)

function openCalcModal(field?: CalculatedField) {
  editingCalcField.value = field || null
  showCalcModal.value = true
}

function handleSaveCalcField(field: CalculatedField) {
  if (editingCalcField.value) {
    emit('updateCalculatedField', field)
  }
  else {
    emit('addCalculatedField', field)
  }
  showCalcModal.value = false
  editingCalcField.value = null
}

// Toggle both row and column totals together
function handleTotalsToggle(checked: boolean) {
  emit('update:showRowTotals', checked)
  emit('update:showColumnTotals', checked)
}

// Convert calculated fields to virtual FieldStats for display
const calculatedFieldsAsStats = computed<ExtendedFieldStats[]>(() => {
  if (!props.calculatedFields)
    return []
  return props.calculatedFields.map(calc => ({
    field: `calc:${calc.id}`,
    type: 'number' as const,
    uniqueCount: 0,
    isNumeric: true,
    isCalculated: true,
    calcId: calc.id,
    calcName: calc.name,
    calcFormula: calc.formula,
  }))
})

// Combined available fields (data fields + calculated fields)
const allAvailableFields = computed<ExtendedFieldStats[]>(() => [
  ...props.availableFields.map(f => ({ ...f, isCalculated: false as const })),
  ...calculatedFieldsAsStats.value,
])

// Assigned fields
const assignedFields = computed(() => {
  const rowSet = new Set(props.rowFields)
  const colSet = new Set(props.columnFields)
  const valueMap = new Map(props.valueFields.map(v => [v.field, v]))

  return allAvailableFields.value
    .filter(f => rowSet.has(f.field) || colSet.has(f.field) || valueMap.has(f.field))
    .map(f => ({
      ...f,
      assignedTo: rowSet.has(f.field)
        ? 'row' as const
        : colSet.has(f.field)
          ? 'column' as const
          : 'value' as const,
      valueConfig: valueMap.get(f.field),
    }))
})

// Unassigned fields (including unassigned calculated fields)
const unassignedFields = computed(() => {
  const rowSet = new Set(props.rowFields)
  const colSet = new Set(props.columnFields)
  const valSet = new Set(props.valueFields.map(v => v.field))

  return allAvailableFields.value.filter(f =>
    !rowSet.has(f.field) && !colSet.has(f.field) && !valSet.has(f.field),
  )
})

const assignedCount = computed(() => assignedFields.value.length)

// Field search
const fieldSearch = ref('')
const filteredUnassignedFields = computed(() => {
  if (!fieldSearch.value.trim())
    return unassignedFields.value
  const search = fieldSearch.value.toLowerCase().trim()
  return unassignedFields.value.filter((f) => {
    // Search by field name or calculated field display name
    const fieldName = f.field.toLowerCase()
    const displayName = f.isCalculated && f.calcName ? f.calcName.toLowerCase() : ''
    return fieldName.includes(search) || displayName.includes(search)
  })
})

// Field type icons
function getFieldIcon(type: FieldStats['type'], isCalculated?: boolean): string {
  if (isCalculated)
    return 'ƒ'
  switch (type) {
    case 'number': return '#'
    case 'date': return '📅'
    case 'boolean': return '✓'
    default: return 'Aa'
  }
}

// Get display name for field (handles calculated fields)
function getFieldDisplayName(field: any): string {
  if (field.isCalculated && field.calcName) {
    return field.calcName
  }
  return field.field
}

function handleDragStart(field: string, event: DragEvent) {
  event.dataTransfer?.setData('text/plain', field)
  event.dataTransfer!.effectAllowed = 'move'
  emit('dragStart', field, event)
}

function handleDragEnd() {
  emit('dragEnd')
}

function handleAggregationChange(field: string, currentAgg: AggregationFunction, newAgg: AggregationFunction) {
  // Prevent changing to Pro aggregations without license
  if (!isAggregationAvailable(newAgg)) {
    console.warn(`[TinyPivot] "${newAgg}" aggregation requires a Pro license. Visit https://tiny-pivot.com/pricing?product=ui to upgrade.`)
    return
  }
  emit('updateAggregation', field, currentAgg, newAgg)
}

function toggleRowColumn(field: string, currentAssignment: 'row' | 'column') {
  if (currentAssignment === 'row') {
    emit('removeRowField', field)
    emit('addColumnField', field)
  }
  else {
    emit('removeColumnField', field)
    emit('addRowField', field)
  }
}

// Axis value filter dropdown state
const openFilterField = ref<string | null>(null)
const filterValueSearch = ref('')

const openFilterValues = computed(() => {
  if (!openFilterField.value || !props.getFieldValues)
    return []
  return props.getFieldValues(openFilterField.value)
})

const openFilterExcluded = computed(() => {
  if (!openFilterField.value)
    return new Set<string>()
  return new Set(props.fieldFilters?.[openFilterField.value] ?? [])
})

const filteredFilterValues = computed(() => {
  const search = filterValueSearch.value.toLowerCase().trim()
  if (!search)
    return openFilterValues.value
  return openFilterValues.value.filter(v => v.toLowerCase().includes(search))
})

// Cap the rendered checkbox list — a high-cardinality field (IDs,
// timestamp-like columns) would otherwise mount tens of thousands of
// DOM nodes and freeze the tab. All/None still act on the full value set.
const MAX_RENDERED_FILTER_VALUES = 200

const visibleFilterValues = computed(() => filteredFilterValues.value.slice(0, MAX_RENDERED_FILTER_VALUES))

const hiddenFilterValueCount = computed(() => filteredFilterValues.value.length - visibleFilterValues.value.length)

const openFilterSelectedCount = computed(() =>
  openFilterValues.value.filter(v => !openFilterExcluded.value.has(v)).length,
)

function canFilterField(field: { field: string, assignedTo: string, isCalculated: boolean }): boolean {
  return !!props.getFieldValues
    && !field.isCalculated
    && (field.assignedTo === 'row' || field.assignedTo === 'column')
}

function hasActiveFilter(field: string): boolean {
  return (props.fieldFilters?.[field]?.length ?? 0) > 0
}

function toggleFilterDropdown(field: string) {
  openFilterField.value = openFilterField.value === field ? null : field
  filterValueSearch.value = ''
}

function toggleFilterValue(field: string, value: string) {
  const excluded = new Set(props.fieldFilters?.[field] ?? [])
  if (excluded.has(value)) {
    excluded.delete(value)
  }
  else {
    excluded.add(value)
  }
  emit('updateFieldFilter', field, Array.from(excluded))
}

function selectAllFilterValues(field: string) {
  emit('updateFieldFilter', field, [])
}

function deselectAllFilterValues(field: string) {
  emit('updateFieldFilter', field, [...openFilterValues.value])
}

function removeField(field: string, assignedTo: 'row' | 'column' | 'value', valueConfig?: PivotValueField) {
  if (assignedTo === 'row') {
    emit('removeRowField', field)
  }
  else if (assignedTo === 'column') {
    emit('removeColumnField', field)
  }
  else if (valueConfig) {
    emit('removeValueField', field, valueConfig.aggregation)
  }
}
</script>

<template>
  <div
    class="vpg-pivot-config"
    :class="theme ? `vpg-theme-${theme}` : ''"
  >
    <!-- Header -->
    <div class="vpg-config-header">
      <h3 class="vpg-config-title">
        <svg class="vpg-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 10h16M4 14h16M4 18h16" />
        </svg>
        Fields
      </h3>
      <div class="vpg-header-actions">
        <button
          v-if="assignedCount > 0"
          class="vpg-action-btn vpg-clear-btn"
          title="Clear all"
          @click="emit('clearConfig')"
        >
          <svg class="vpg-icon-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Assigned Fields -->
    <div v-if="assignedCount > 0" class="vpg-assigned-section">
      <div class="vpg-section-label">
        Active
      </div>
      <div class="vpg-assigned-list">
        <template v-for="field in assignedFields" :key="field.field">
          <div
            class="vpg-assigned-item"
            :class="[`vpg-type-${field.assignedTo}`, { 'vpg-type-calc': field.isCalculated }]"
            :title="field.isCalculated ? field.calcFormula : field.field"
            draggable="true"
            @dragstart="handleDragStart(field.field, $event)"
            @dragend="handleDragEnd"
          >
            <div class="vpg-item-main">
              <span class="vpg-item-badge" :class="[field.assignedTo, { calc: field.isCalculated }]">
                {{ field.isCalculated ? 'ƒ' : (field.assignedTo === 'row' ? 'R' : field.assignedTo === 'column' ? 'C' : getAggregationSymbol(field.valueConfig?.aggregation || 'sum')) }}
              </span>
              <span class="vpg-item-name">{{ getFieldDisplayName(field) }}</span>
            </div>

            <div class="vpg-item-actions">
              <button
                v-if="canFilterField(field)"
                class="vpg-filter-btn"
                :class="{ 'vpg-filter-btn-active': hasActiveFilter(field.field) || openFilterField === field.field }"
                :title="hasActiveFilter(field.field) ? `Filter items (${fieldFilters?.[field.field]?.length} hidden)` : 'Filter items'"
                @click.stop="toggleFilterDropdown(field.field)"
              >
                <svg class="vpg-icon-xs" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 4h18l-7 8v6l-4 2v-8L3 4z" />
                </svg>
              </button>

              <button
                v-if="field.assignedTo === 'row' || field.assignedTo === 'column'"
                class="vpg-toggle-btn"
                :title="field.assignedTo === 'row' ? 'Move to Columns' : 'Move to Rows'"
                @click.stop="toggleRowColumn(field.field, field.assignedTo)"
              >
                <svg class="vpg-icon-xs" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                </svg>
              </button>

              <select
                v-if="field.assignedTo === 'value' && field.valueConfig"
                class="vpg-agg-select"
                :value="field.valueConfig.aggregation"
                @change="handleAggregationChange(field.field, field.valueConfig!.aggregation, ($event.target as HTMLSelectElement).value as AggregationFunction)"
                @click.stop
              >
                <option
                  v-for="agg in aggregationOptions"
                  :key="agg.value"
                  :value="agg.value"
                  :disabled="aggregationRequiresPro(agg.value) && !canUseAdvancedAggregations"
                >
                  {{ agg.symbol }} {{ agg.label }}{{ aggregationRequiresPro(agg.value) && !canUseAdvancedAggregations ? ' (Pro)' : '' }}
                </option>
              </select>

              <button
                class="vpg-remove-btn"
                title="Remove"
                @click.stop="removeField(field.field, field.assignedTo, field.valueConfig)"
              >
                ×
              </button>
            </div>
          </div>

          <!-- Axis value filter panel -->
          <div v-if="openFilterField === field.field && canFilterField(field)" class="vpg-filter-panel">
            <div class="vpg-filter-panel-header">
              <span class="vpg-filter-panel-count">{{ openFilterSelectedCount }} of {{ openFilterValues.length }} shown</span>
              <div class="vpg-filter-quick-actions">
                <button class="vpg-filter-quick-btn" @click="selectAllFilterValues(field.field)">
                  All
                </button>
                <button class="vpg-filter-quick-btn" @click="deselectAllFilterValues(field.field)">
                  None
                </button>
              </div>
            </div>
            <input
              v-if="openFilterValues.length > 8"
              v-model="filterValueSearch"
              type="text"
              class="vpg-filter-search"
              placeholder="Search values..."
            >
            <div class="vpg-filter-value-list">
              <label
                v-for="value in visibleFilterValues"
                :key="value"
                class="vpg-filter-value-item"
              >
                <input
                  type="checkbox"
                  :checked="!openFilterExcluded.has(value)"
                  @change="toggleFilterValue(field.field, value)"
                >
                <span class="vpg-filter-value-label" :title="value">{{ value }}</span>
              </label>
              <div v-if="hiddenFilterValueCount > 0" class="vpg-empty-hint">
                {{ hiddenFilterValueCount }} more — search to narrow the list
              </div>
              <div v-if="filteredFilterValues.length === 0" class="vpg-empty-hint">
                No matching values
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- Unassigned Fields -->
    <div class="vpg-unassigned-section">
      <div class="vpg-section-header">
        <div class="vpg-section-label">
          Available <span class="vpg-count">{{ unassignedFields.length }}</span>
        </div>
      </div>

      <!-- Field Search -->
      <div class="vpg-field-search">
        <svg class="vpg-search-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input
          v-model="fieldSearch"
          type="text"
          placeholder="Search fields..."
          class="vpg-search-input"
        >
        <button v-if="fieldSearch" class="vpg-clear-search" @click="fieldSearch = ''">
          <svg class="vpg-icon-xs" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="vpg-field-list">
        <div
          v-for="field in filteredUnassignedFields"
          :key="field.field"
          class="vpg-field-item"
          :class="{
            'vpg-is-numeric': field.isNumeric && !field.isCalculated,
            'vpg-is-calculated': field.isCalculated,
          }"
          :title="field.isCalculated ? field.calcFormula : field.field"
          draggable="true"
          @dragstart="handleDragStart(field.field, $event)"
          @dragend="handleDragEnd"
        >
          <span class="vpg-field-type-icon" :class="{ 'vpg-calc-type': field.isCalculated }">
            {{ getFieldIcon(field.type, field.isCalculated) }}
          </span>
          <span class="vpg-field-name">{{ getFieldDisplayName(field) }}</span>
          <template v-if="field.isCalculated">
            <button
              class="vpg-field-edit"
              title="Edit calculated field"
              @click.stop="openCalcModal(calculatedFields?.find(c => c.id === field.calcId))"
            >
              ✎
            </button>
            <button
              class="vpg-field-delete"
              title="Delete calculated field"
              @click.stop="field.calcId && emit('removeCalculatedField', field.calcId)"
            >
              ×
            </button>
          </template>
          <template v-else>
            <span class="vpg-unique-count">{{ field.uniqueCount }}</span>
          </template>
        </div>
        <div v-if="filteredUnassignedFields.length === 0 && fieldSearch" class="vpg-empty-hint">
          No fields match "{{ fieldSearch }}"
        </div>
        <div v-else-if="unassignedFields.length === 0" class="vpg-empty-hint">
          All fields assigned
        </div>
      </div>
    </div>

    <!-- Options -->
    <div class="vpg-options-section">
      <label class="vpg-option-toggle">
        <input
          type="checkbox"
          :checked="showRowTotals"
          @change="handleTotalsToggle(($event.target as HTMLInputElement).checked)"
        >
        <span>Totals</span>
      </label>
      <button class="vpg-calc-btn" title="Add calculated field (e.g. Profit Margin %)" @click="openCalcModal()">
        <span class="vpg-calc-icon">ƒ</span>
        <span>+ Calc</span>
      </button>
    </div>

    <!-- Calculated Field Modal -->
    <CalculatedFieldModal
      :show="showCalcModal"
      :available-fields="numericFieldNames"
      :existing-field="editingCalcField"
      :theme="theme"
      @close="showCalcModal = false; editingCalcField = null"
      @save="handleSaveCalcField"
    />
  </div>
</template>

<style scoped>
.vpg-pivot-config {
  background: var(--vpg-surface-bg);
  border: 1px solid var(--vpg-border-default);
  border-radius: 0.5rem;
  box-shadow: 0 1px 3px 0 rgb(0 0 0 / 0.1);
  overflow: hidden;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.vpg-config-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.5rem 0.75rem;
  background: var(--vpg-surface-panel);
  border-bottom: 1px solid var(--vpg-border-default);
  flex-shrink: 0;
}

.vpg-config-title {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--vpg-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.05em;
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

.vpg-header-actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.vpg-action-btn {
  padding: 0.375rem;
  border-radius: 0.25rem;
  background: transparent;
  border: none;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-clear-btn {
  color: var(--vpg-text-muted);
}

.vpg-clear-btn:hover {
  background: #fee2e2;
  color: #ef4444;
}

.vpg-section-label {
  font-size: 0.625rem;
  font-weight: 700;
  color: var(--vpg-text-muted);
  text-transform: uppercase;
  letter-spacing: 0.1em;
  padding: 0.25rem 0.5rem;
}

.vpg-section-label .vpg-count {
  color: var(--vpg-border-strong);
  margin-left: 0.25rem;
}

.vpg-assigned-section {
  border-bottom: 1px solid var(--vpg-border-default);
  background: linear-gradient(to bottom, var(--vpg-surface-panel), var(--vpg-surface-bg));
  padding-bottom: 0.5rem;
  flex-shrink: 0;
}

.vpg-assigned-list {
  padding: 0 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.vpg-assigned-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem;
  border-radius: 0.5rem;
  font-size: 0.75rem;
  cursor: grab;
  transition: all 0.15s;
}

.vpg-assigned-item:active {
  cursor: grabbing;
  transform: scale(0.98);
}

.vpg-assigned-item.vpg-type-row {
  background: var(--vpg-dim-row-bg);
  border: 1px solid var(--vpg-dim-row-border);
}

.vpg-assigned-item.vpg-type-column {
  background: var(--vpg-dim-col-bg);
  border: 1px solid var(--vpg-dim-col-border);
}

.vpg-assigned-item.vpg-type-value {
  background: var(--vpg-dim-value-bg);
  border: 1px solid var(--vpg-dim-value-border);
}

.vpg-assigned-item.vpg-type-calc {
  background: var(--vpg-dim-calc-bg);
  border: 1px solid var(--vpg-dim-calc-border);
  cursor: pointer;
}

.vpg-item-main {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

.vpg-item-badge {
  width: 1.25rem;
  height: 1.25rem;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.625rem;
  font-weight: 700;
  border-radius: 0.25rem;
}

.vpg-item-badge.row {
  background: var(--vpg-dim-row-border);
  color: var(--vpg-dim-row-text);
}

.vpg-item-badge.column {
  background: var(--vpg-dim-col-border);
  color: var(--vpg-dim-col-text);
}

.vpg-item-badge.value {
  background: var(--vpg-dim-value-border);
  color: var(--vpg-dim-value-text);
}

.vpg-item-badge.calc {
  background: var(--vpg-dim-calc-border);
  color: var(--vpg-dim-calc-text);
}

.vpg-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  color: var(--vpg-text-primary);
}

.vpg-item-actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  flex-shrink: 0;
}

.vpg-toggle-btn {
  width: 1.25rem;
  height: 1.25rem;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 0.25rem;
  color: var(--vpg-text-muted);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-toggle-btn:hover {
  background: var(--vpg-surface-elevated);
  color: var(--vpg-text-secondary);
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
}

.vpg-filter-btn {
  width: 1.25rem;
  height: 1.25rem;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 0.25rem;
  color: var(--vpg-text-muted);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-filter-btn:hover {
  background: var(--vpg-surface-elevated);
  color: var(--vpg-text-secondary);
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
}

.vpg-filter-btn-active,
.vpg-filter-btn-active:hover {
  color: var(--vpg-accent);
  background: var(--vpg-surface-elevated);
}

.vpg-filter-panel {
  margin: 0 0 0.25rem 0.75rem;
  padding: 0.375rem;
  border: 1px solid var(--vpg-border-default);
  border-radius: 0.375rem;
  background: var(--vpg-surface-elevated);
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
}

.vpg-filter-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.vpg-filter-panel-count {
  font-size: 0.625rem;
  color: var(--vpg-text-muted);
}

.vpg-filter-quick-actions {
  display: flex;
  gap: 0.25rem;
}

.vpg-filter-quick-btn {
  padding: 0.125rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 500;
  border-radius: 0.25rem;
  background: transparent;
  border: 1px solid var(--vpg-border-default);
  color: var(--vpg-text-secondary);
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-filter-quick-btn:hover {
  border-color: var(--vpg-border-strong);
  background: var(--vpg-surface-panel);
}

.vpg-filter-search {
  width: 100%;
  padding: 0.25rem 0.5rem;
  font-size: 0.6875rem;
  border: 1px solid var(--vpg-border-default);
  border-radius: 0.25rem;
  background: var(--vpg-surface-bg);
  color: var(--vpg-text-primary);
}

.vpg-filter-search::placeholder {
  color: var(--vpg-text-muted);
}

.vpg-filter-search:focus {
  outline: none;
  box-shadow: 0 0 0 1px #6366f1;
  border-color: #6366f1;
}

.vpg-filter-value-list {
  max-height: 10rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.vpg-filter-value-item {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.1875rem 0.25rem;
  font-size: 0.6875rem;
  color: var(--vpg-text-secondary);
  border-radius: 0.25rem;
  cursor: pointer;
  user-select: none;
}

.vpg-filter-value-item:hover {
  background: var(--vpg-surface-hover);
  color: var(--vpg-text-primary);
}

.vpg-filter-value-item input {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  display: inline-grid;
  place-content: center;
  width: 0.8125rem;
  height: 0.8125rem;
  margin: 0;
  flex-shrink: 0;
  background: var(--vpg-surface-bg);
  border: 1px solid var(--vpg-border-strong);
  border-radius: 0.1875rem;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.vpg-filter-value-item:hover input {
  border-color: var(--vpg-accent);
}

.vpg-filter-value-item input::after {
  content: '';
  width: 0.25rem;
  height: 0.4375rem;
  border: solid var(--vpg-text-inverse);
  border-width: 0 1.5px 1.5px 0;
  transform: translateY(-0.5px) rotate(45deg) scale(0);
  transition: transform 0.1s ease;
}

.vpg-filter-value-item input:checked {
  background: var(--vpg-accent);
  border-color: var(--vpg-accent);
}

.vpg-filter-value-item input:checked::after {
  transform: translateY(-0.5px) rotate(45deg) scale(1);
}

.vpg-filter-value-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vpg-agg-select {
  font-size: 0.625rem;
  background: var(--vpg-surface-elevated);
  border: 1px solid var(--vpg-dim-value-border);
  border-radius: 0.25rem;
  padding: 0.125rem 0.25rem;
  color: var(--vpg-dim-value-text);
  font-weight: 500;
  min-width: 70px;
  cursor: pointer;
}

.vpg-agg-select:focus {
  outline: none;
  box-shadow: 0 0 0 1px var(--vpg-dim-value-text);
}

.vpg-remove-btn {
  width: 1.25rem;
  height: 1.25rem;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.875rem;
  line-height: 1;
  color: var(--vpg-text-muted);
  background: transparent;
  border: none;
  border-radius: 50%;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-remove-btn:hover {
  background: #fee2e2;
  color: #ef4444;
}

.vpg-unassigned-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.vpg-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 0.5rem;
}

.vpg-field-search {
  position: relative;
  margin: 0 0.5rem 0.5rem;
}

.vpg-search-icon {
  position: absolute;
  left: 0.5rem;
  top: 50%;
  transform: translateY(-50%);
  width: 0.875rem;
  height: 0.875rem;
  color: var(--vpg-text-muted);
  pointer-events: none;
}

.vpg-search-input {
  width: 100%;
  padding: 0.375rem 1.75rem 0.375rem 1.75rem;
  font-size: 0.75rem;
  border: 1px solid var(--vpg-border-default);
  border-radius: 0.375rem;
  background: var(--vpg-surface-elevated);
  color: var(--vpg-text-primary);
}

.vpg-search-input::placeholder {
  color: var(--vpg-text-muted);
}

.vpg-search-input:focus {
  outline: none;
  box-shadow: 0 0 0 1px #6366f1;
  border-color: #6366f1;
}

.vpg-clear-search {
  position: absolute;
  right: 0.5rem;
  top: 50%;
  transform: translateY(-50%);
  padding: 0.125rem;
  border-radius: 0.25rem;
  color: var(--vpg-text-muted);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-clear-search:hover {
  background: var(--vpg-surface-hover);
  color: var(--vpg-text-secondary);
}

.vpg-field-list {
  flex: 1;
  overflow-y: auto;
  padding: 0 0.5rem 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.vpg-field-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem;
  border-radius: 0.375rem;
  font-size: 0.75rem;
  cursor: grab;
  background: var(--vpg-surface-elevated);
  border: 1px solid var(--vpg-border-default);
  color: var(--vpg-text-secondary);
  transition: all 0.15s;
}

.vpg-field-item:hover {
  border-color: var(--vpg-border-strong);
  background: var(--vpg-surface-panel);
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
}

.vpg-field-item:active {
  cursor: grabbing;
  transform: scale(0.98);
}

.vpg-field-item.vpg-is-numeric {
  border-color: var(--vpg-dim-value-border);
  background: var(--vpg-dim-value-bg);
}

.vpg-field-item.vpg-is-calculated {
  border-color: var(--vpg-dim-calc-border);
  background: var(--vpg-dim-calc-bg);
}

.vpg-calc-type {
  background: var(--vpg-dim-calc-border) !important;
  color: var(--vpg-dim-calc-text) !important;
}

.vpg-field-edit,
.vpg-field-delete {
  width: 1.125rem;
  height: 1.125rem;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.75rem;
  line-height: 1;
  color: var(--vpg-text-muted);
  background: transparent;
  border: none;
  border-radius: 50%;
  cursor: pointer;
  transition: all 0.15s;
  flex-shrink: 0;
}

.vpg-field-edit:hover {
  background: #e0e7ff;
  color: var(--vpg-accent);
}

.vpg-field-delete:hover {
  background: #fee2e2;
  color: #ef4444;
}

.vpg-field-type-icon {
  width: 1.25rem;
  height: 1.25rem;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.625rem;
  font-weight: 700;
  background: var(--vpg-surface-hover);
  border-radius: 0.25rem;
  color: var(--vpg-text-secondary);
  flex-shrink: 0;
}

.vpg-field-item.vpg-is-numeric .vpg-field-type-icon {
  background: var(--vpg-dim-value-border);
  color: var(--vpg-dim-value-text);
}

.vpg-field-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.vpg-unique-count {
  font-size: 0.625rem;
  color: var(--vpg-text-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.vpg-empty-hint {
  font-size: 0.6875rem;
  color: var(--vpg-text-muted);
  font-style: italic;
  text-align: center;
  padding: 1rem;
}

.vpg-options-section {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border-top: 1px solid var(--vpg-border-default);
  background: var(--vpg-surface-panel);
  flex-shrink: 0;
}

.vpg-option-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.4375rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--vpg-text-secondary);
  cursor: pointer;
  user-select: none;
  transition: color 0.15s;
}

.vpg-option-toggle:hover {
  color: var(--vpg-text-primary);
}

.vpg-option-toggle input {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  display: inline-grid;
  place-content: center;
  width: 0.9375rem;
  height: 0.9375rem;
  margin: 0;
  flex-shrink: 0;
  background: var(--vpg-surface-bg);
  border: 1px solid var(--vpg-border-strong);
  border-radius: 0.2rem;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.vpg-option-toggle:hover input {
  border-color: var(--vpg-accent);
}

.vpg-option-toggle input::after {
  content: '';
  width: 0.3125rem;
  height: 0.5rem;
  border: solid var(--vpg-text-inverse);
  border-width: 0 1.75px 1.75px 0;
  transform: translateY(-0.5px) rotate(45deg) scale(0);
  transition: transform 0.1s ease;
}

.vpg-option-toggle input:checked {
  background: var(--vpg-accent);
  border-color: var(--vpg-accent);
}

.vpg-option-toggle input:checked::after {
  transform: translateY(-0.5px) rotate(45deg) scale(1);
}

.vpg-calc-btn {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.25rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 500;
  border-radius: 0.25rem;
  background: var(--vpg-dim-calc-bg);
  color: var(--vpg-dim-calc-text);
  border: 1px solid var(--vpg-dim-calc-border);
  cursor: pointer;
  transition: all 0.15s;
}

.vpg-calc-btn:hover {
  background: var(--vpg-dim-calc-border);
  border-color: var(--vpg-dim-calc-text);
}

.vpg-calc-icon {
  font-size: 0.75rem;
  font-weight: 700;
}

/* Scrollbar */
.vpg-field-list::-webkit-scrollbar {
  width: 0.375rem;
}

.vpg-field-list::-webkit-scrollbar-track {
  background: transparent;
}

.vpg-field-list::-webkit-scrollbar-thumb {
  background: var(--vpg-border-default);
  border-radius: 9999px;
}

.vpg-field-list::-webkit-scrollbar-thumb:hover {
  background: var(--vpg-border-strong);
}
</style>

<style>
/* Dark mode - PivotConfig
 * Most chrome surface/text overrides are now handled by --vpg-* tokens.
 * Rules below cover token-mismatches (card uses panel surface in dark) and
 * decorative/rgba accents that fall outside the chrome token system.
 */
.vpg-theme-dark .vpg-pivot-config {
  background: var(--vpg-surface-panel);
}

.vpg-theme-dark .vpg-config-header {
  background: var(--vpg-surface-bg);
}

.vpg-theme-dark .vpg-pivot-config .vpg-clear-btn:hover {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}

.vpg-theme-dark .vpg-assigned-section {
  background: linear-gradient(to bottom, var(--vpg-surface-bg), var(--vpg-surface-panel));
}

.vpg-theme-dark .vpg-pivot-config .vpg-toggle-btn:hover {
  background: var(--vpg-surface-hover);
  color: #cbd5e1;
}

.vpg-theme-dark .vpg-pivot-config .vpg-agg-select {
  background: var(--vpg-surface-bg);
}

.vpg-theme-dark .vpg-pivot-config .vpg-filter-panel {
  background: var(--vpg-surface-bg);
}

.vpg-theme-dark .vpg-pivot-config .vpg-filter-btn:hover {
  background: var(--vpg-surface-hover);
  color: #cbd5e1;
}

.vpg-theme-dark .vpg-pivot-config .vpg-filter-btn-active,
.vpg-theme-dark .vpg-pivot-config .vpg-filter-btn-active:hover {
  color: #a5b4fc;
}

.vpg-theme-dark .vpg-pivot-config .vpg-filter-search {
  background: var(--vpg-surface-panel);
}

.vpg-theme-dark .vpg-pivot-config .vpg-remove-btn:hover {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}

.vpg-theme-dark .vpg-pivot-config .vpg-search-input {
  background: var(--vpg-surface-bg);
}

.vpg-theme-dark .vpg-pivot-config .vpg-clear-search:hover {
  color: #cbd5e1;
}

.vpg-theme-dark .vpg-pivot-config .vpg-field-item {
  background: var(--vpg-surface-bg);
  color: #cbd5e1;
}

.vpg-theme-dark .vpg-field-edit:hover {
  background: rgba(99, 102, 241, 0.2);
  color: #a5b4fc;
}

.vpg-theme-dark .vpg-field-delete:hover {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}
</style>
