<script setup lang="ts">
import { computed, ref } from 'vue'
import RetroWindow from './RetroWindow.vue'

interface StudioView {
  id: 'lineage' | 'sql'
  label: string
  themeLabel: string
  src: string
  alt: string
  caption: string
}

const VIEWS: readonly StudioView[] = [
  {
    id: 'lineage',
    label: 'Visual Lineage',
    themeLabel: 'Graphite',
    src: '/studio/studio-lineage-graphite.webp',
    alt: 'TinyPivot Studio in Graphite theme showing the 4-pane IDE: verified Agent Q&A on the left, interactive visual SQL lineage DAG (orders and accounts tables joining into clean_orders and monthly_mrr CTEs into the chart) on top right, stacked bar chart in the middle, and Data Frame below.',
    caption: 'Interactive lineage DAG traces every source table, CTE stage, and column straight into the chart — click any column pill to highlight its path.',
  },
  {
    id: 'sql',
    label: 'SQL Workbench',
    themeLabel: 'Sand',
    src: '/studio/studio-sql-sand.webp',
    alt: 'TinyPivot Studio in Sand theme showing the 4-pane IDE: verified Agent Q&A on the left, formatted multi-CTE SQL editor on top right, stacked bar chart in the middle, and Data Frame below.',
    caption: 'The exact multi-CTE SQL backing every chart stays one click away — edit, format, and rerun locally without burning another agent turn.',
  },
] as const

const CALLOUTS = [
  { n: '01', title: 'Agent Q&A', body: 'Every quoted figure is checked against the data and underlined in green.' },
  { n: '02', title: 'SQL & Lineage DAG', body: 'Self-contained CTEs plus a visual table-and-column graph for every view.' },
  { n: '03', title: 'Interactive Chart & Pivot', body: 'Switch chart types, pivot dimensions, and 13 crisp light & dark themes.' },
  { n: '04', title: 'Full Local Data Frame', body: 'Inspect, search, sort, resize density (S/M/L), or export CSV & styled .xlsx.' },
] as const

const activeId = ref<'lineage' | 'sql'>('lineage')
const current = computed(() => VIEWS.find(v => v.id === activeId.value) ?? VIEWS[0])
</script>

<template>
  <div class="studio-showcase">
    <RetroWindow title="TinyPivot Studio · 127.0.0.1:47317" flush>
      <template #corner>
        <span class="showcase-corner mono">{{ current.themeLabel }}</span>
      </template>

      <div class="showcase-bar">
        <div class="showcase-tabs" role="tablist" aria-label="TinyPivot Studio views">
          <button
            v-for="view in VIEWS"
            :key="view.id"
            type="button"
            role="tab"
            :aria-selected="activeId === view.id"
            class="showcase-tab mono"
            :class="{ active: activeId === view.id }"
            @click="activeId = view.id"
          >
            {{ view.label }}
            <span class="showcase-tab-theme">{{ view.themeLabel }}</span>
          </button>
        </div>
        <p class="showcase-caption">
          {{ current.caption }}
        </p>
      </div>

      <figure class="showcase-figure">
        <img
          :src="current.src"
          :alt="current.alt"
          width="1920"
          height="1142"
          loading="lazy"
          decoding="async"
          class="showcase-img"
        >
      </figure>
    </RetroWindow>

    <ol class="showcase-callouts" aria-label="TinyPivot Studio panes">
      <li v-for="item in CALLOUTS" :key="item.n" class="showcase-callout">
        <span class="showcase-n mono">{{ item.n }}</span>
        <div class="showcase-callout-copy">
          <strong class="showcase-callout-title">{{ item.title }}</strong>
          <span class="showcase-callout-body">{{ item.body }}</span>
        </div>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.studio-showcase {
  display: grid;
  gap: 18px;
}

.showcase-corner {
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  white-space: nowrap;
}

.showcase-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 10px 14px;
  border-bottom: var(--line);
  background: var(--paper-raised);
}

.showcase-tabs {
  display: inline-flex;
  max-width: 100%;
  border: var(--line);
  background: var(--paper);
}

.showcase-tab {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px 6px;
  padding: 6px 11px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
}

.showcase-tab + .showcase-tab {
  border-left: var(--line);
}

.showcase-tab:hover:not(.active) {
  background: var(--paper-sunk);
}

.showcase-tab.active {
  background: var(--ink);
  color: var(--paper);
}

.showcase-tab-theme {
  font-weight: 500;
  opacity: 0.72;
}

.showcase-caption {
  flex: 1 1 280px;
  margin: 0;
  color: var(--ink-muted);
  font-size: 0.92rem;
  line-height: 1.4;
}

.showcase-figure {
  margin: 0;
  background: #14171d;
  line-height: 0;
}

.showcase-img {
  display: block;
  width: 100%;
  height: auto;
}

.showcase-callouts {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.showcase-callout {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border: var(--line);
  background: var(--paper);
}

.showcase-n {
  flex: none;
  color: var(--accent);
  font-size: 0.74rem;
  font-weight: 700;
  line-height: 1.4;
}

.showcase-callout-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.showcase-callout-title {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--ink);
}

.showcase-callout-body {
  font-size: 0.9rem;
  line-height: 1.4;
  color: var(--ink-muted);
}

@media (min-width: 720px) {
  .showcase-callouts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 1020px) {
  .showcase-callouts {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
