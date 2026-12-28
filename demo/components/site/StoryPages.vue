<script setup lang="ts">
/**
 * Story pages: one question at a time, answered by an infographic the library draws live from
 * sample rows, each in the Studio theme that suits its subject. Long pages open folded.
 */
import type { D3ChartSpec } from '@smallwebco/tinypivot-core/d3'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import ChartHost from '../../../packages/vue/src/components/ChartHost.vue'
import { storyPages, storyTheme, storyThemeColors, storyThemeName } from '../../site/storyPages'
import RetroWindow from './RetroWindow.vue'

/** Pages taller than this start folded, so the section never takes over the homepage. */
const FOLD_PX = 640

const active = ref(0)
const open = ref(false)
const tall = ref(false)
/** The renderer and its chart engines load only once the section is near the screen. */
const near = ref(false)
const root = ref<HTMLElement | null>(null)
const stage = ref<HTMLElement | null>(null)
const tabs = ref<HTMLButtonElement[]>([])

const page = computed(() => storyPages[active.value])
const spec = computed<D3ChartSpec>(() => ({ config: page.value.config, data: page.value.rows, theme: storyTheme(page.value), animate: true }))
const colors = computed(() => {
  const { surface, ink } = storyThemeColors(page.value)
  return { '--story-surface': surface, '--story-ink': ink }
})
const folded = computed(() => tall.value && !open.value)

let nearby: IntersectionObserver | undefined
let sizes: ResizeObserver | undefined

function show(index: number) {
  active.value = index
  open.value = false
}

async function step(offset: number) {
  show((active.value + offset + storyPages.length) % storyPages.length)
  await nextTick()
  tabs.value[active.value]?.focus()
}

function toggle() {
  open.value = !open.value
  if (!open.value)
    root.value?.scrollIntoView({ block: 'start' })
}

onMounted(() => {
  nearby = new IntersectionObserver((entries) => {
    if (entries.some(entry => entry.isIntersecting)) {
      near.value = true
      nearby?.disconnect()
    }
  }, { rootMargin: '600px' })
  nearby.observe(root.value!)
  sizes = new ResizeObserver(() => {
    tall.value = stage.value!.offsetHeight > FOLD_PX + 120
  })
  sizes.observe(stage.value!)
})

onBeforeUnmount(() => {
  nearby?.disconnect()
  sizes?.disconnect()
})
</script>

<template>
  <div ref="root" class="stories">
    <div class="story-tabs" role="tablist" aria-label="Example questions" @keydown.right.prevent="step(1)" @keydown.left.prevent="step(-1)">
      <button
        v-for="(item, index) in storyPages"
        :id="`story-tab-${item.id}`"
        :key="item.id"
        ref="tabs"
        type="button"
        role="tab"
        class="story-tab mono"
        aria-controls="story-panel"
        :aria-selected="index === active"
        :tabindex="index === active ? 0 : -1"
        @click="show(index)"
      >
        <span class="story-swatch" :style="{ background: storyThemeColors(item).surface }" aria-hidden="true">
          <span :style="{ background: storyThemeColors(item).accent }" />
        </span>
        {{ item.tab }}
      </button>
    </div>

    <RetroWindow title="TinyPivot Studio" flush>
      <template #corner>
        <span class="story-theme mono">{{ storyThemeName(page) }} theme</span>
      </template>
      <p class="story-question">
        “{{ page.question }}”
      </p>
      <div
        id="story-panel"
        role="tabpanel"
        :aria-labelledby="`story-tab-${page.id}`"
        class="story-stage"
        :class="{ folded }"
        :style="{ ...colors, maxHeight: folded ? `${FOLD_PX}px` : undefined }"
      >
        <div ref="stage" class="story-page">
          <ChartHost v-if="near" :key="page.id" :spec="spec" />
        </div>
      </div>
      <button v-if="tall" type="button" class="story-more mono" :aria-expanded="open" aria-controls="story-panel" @click="toggle">
        {{ open ? 'Fold the page ↑' : 'See the whole page ↓' }}
      </button>
    </RetroWindow>

    <p class="story-foot">
      Drawn live in your browser from made-up data. The pages are free; these five themes come with Pro.
    </p>
  </div>
</template>

<style scoped>
.stories {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
}

.story-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.story-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--tap);
  padding: 6px 14px 6px 8px;
  border: var(--line);
  background: var(--paper);
  color: var(--ink);
  font-size: 0.76rem;
  font-weight: 600;
  cursor: pointer;
}

.story-tab:hover:not([aria-selected='true']) {
  background: var(--paper-sunk);
}

.story-tab[aria-selected='true'] {
  background: var(--ink);
  color: var(--paper);
}

/* The theme in miniature: its surface with a chip of its accent. */
.story-swatch {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 1.5px solid var(--ink);
}

.story-tab[aria-selected='true'] .story-swatch {
  border-color: var(--paper);
}

.story-swatch span {
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.story-theme {
  font-size: 0.68rem;
  font-weight: 600;
  white-space: nowrap;
}

.story-question {
  margin: 0;
  padding: 14px 18px;
  border-bottom: var(--line);
  background: var(--paper-raised);
  font: italic 400 1.45rem/1.2 var(--font-display);
}

.story-stage {
  position: relative;
  overflow: hidden;
  background: var(--story-surface);
}

.story-page {
  min-height: 420px;
  padding: 12px 0;
}

.story-stage.folded::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 120px;
  background: linear-gradient(transparent, var(--story-surface));
  pointer-events: none;
}

.story-more {
  display: block;
  width: 100%;
  min-height: var(--tap);
  border: 0;
  border-top: var(--line);
  background: var(--paper);
  color: var(--ink);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}

.story-more:hover {
  background: var(--paper-sunk);
}

/* The page is as tall as its content here; in the Studio it scrolls inside its pane. */
.story-page :deep(.vpg-d3-host),
.story-page :deep(.vpg-ig) {
  height: auto;
  overflow: visible;
}

.story-foot {
  margin: 0;
  color: var(--ink-muted);
  font-size: 0.9rem;
}
</style>
