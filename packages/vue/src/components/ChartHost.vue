<script setup lang="ts">
/**
 * TinyPivot Vue - chart host.
 * Loads the engine that draws the chart type on first use and keeps it in sync with the spec.
 * Give it a `key` per engine, so a new engine starts from an empty host.
 */
import type { D3ChartHandle, D3ChartSpec } from '@smallwebco/tinypivot-core/d3'
import { isD3ChartConfig } from '@smallwebco/tinypivot-core'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  spec: D3ChartSpec
}>()

const host = ref<HTMLDivElement | null>(null)
const loadError = ref<string | null>(null)
let handle: D3ChartHandle | null = null
let unmounted = false

onMounted(() => {
  const load = isD3ChartConfig(props.spec.config)
    ? import('@smallwebco/tinypivot-core/d3').then(m => m.mountD3Chart)
    : import('@smallwebco/tinypivot-core/echarts').then(m => m.mountEChart)
  load
    .then((mount) => {
      if (!unmounted && host.value)
        handle = mount(host.value, props.spec)
    })
    .catch((error: unknown) => {
      if (!unmounted)
        loadError.value = error instanceof Error ? error.message : String(error)
    })
})

watch(() => props.spec, (next) => {
  handle?.update(next)
})

onBeforeUnmount(() => {
  unmounted = true
  handle?.destroy()
  handle = null
})
</script>

<template>
  <div v-if="loadError" class="vpg-chart-loading">
    <span>Could not load the chart renderer: {{ loadError }}</span>
  </div>
  <div v-else ref="host" class="vpg-d3-host" :data-chart-type="spec.config.type" />
</template>
