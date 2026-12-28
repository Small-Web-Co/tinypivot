<script setup lang="ts">
import { ref } from 'vue'
import HarnessReel from '../components/HarnessReel.vue'
import CopyCommand from '../components/site/CopyCommand.vue'
import DirectConnections from '../components/site/DirectConnections.vue'
import DownloadCount from '../components/site/DownloadCount.vue'
import HeroCharts from '../components/site/HeroCharts.vue'
import InstallBox from '../components/site/InstallBox.vue'
import MobileInstallEmail from '../components/site/MobileInstallEmail.vue'
import ModelComparisonChart from '../components/site/ModelComparisonChart.vue'
import RetroWindow from '../components/site/RetroWindow.vue'
import StatHighlights from '../components/site/StatHighlights.vue'
import StoryPages from '../components/site/StoryPages.vue'
import StudioShowcase from '../components/site/StudioShowcase.vue'
import TestimonialCarousel from '../components/site/TestimonialCarousel.vue'
import { benchmarkHeadline } from '../site/benchmark'
import { modelChartHighlights } from '../site/modelChart'
import { TRUST_BENCH_TOTALS, trustBenchRows } from '../site/whitepaper'

const facts = ['Free · unlimited local rows', 'runs on your machine', 'no signup'] as const

const showcaseTab = ref<'studio' | 'sessions'>('studio')
const showModelBenchmarks = ref(false)

const modelHighlights = modelChartHighlights()
const opusCostCut = (() => {
  const opus = trustBenchRows.find(r => r.id === 'opus')!
  return Math.floor((1 - opus.proCost / opus.baselineCost) * 100)
})()
const headline = benchmarkHeadline()

const steps = [
  {
    n: '01',
    title: 'Ask your agent about any data',
    body: 'Point Claude, Cursor, Codex, OpenCode, Antigravity, or pi at a CSV, Parquet, Excel file, or your SQL warehouse.',
  },
  {
    n: '02',
    title: 'Runs locally & checks the math',
    body: 'TinyPivot executes DuckDB or warehouse SQL directly — zero raw rows go to the LLM — and flags silent traps like double-counted joins or partial months.',
  },
  {
    n: '03',
    title: 'Inspect & share in Studio',
    body: 'A live local Studio opens beside your agent with interactive charts, pivot tables, editable SQL, lineage, and one-click HTML or Excel export.',
  },
] as const

const proofStats = [
  {
    kicker: 'Accuracy on trap tasks',
    value: '91% → 100%',
    detail: `Across ${TRUST_BENCH_TOTALS.models} AI models on ${TRUST_BENCH_TOTALS.tasksPerModel} real analysis tasks with hidden traps.`,
    to: '/whitepaper#internal',
    link: 'See the tests',
  },
  {
    kicker: 'Speed on stats & cohorts',
    value: '2× faster',
    detail: 'A/B tests, regressions, anomalies, and cohorts run in one tested step instead of trial-and-error code.',
    to: '/whitepaper#internal',
    link: 'See the timings',
  },
  {
    kicker: 'Token & API cost',
    value: `${opusCostCut}% less`,
    detail: `On Claude Opus vs bare Python (${headline.cheaperThanPythonPct}% cheaper per question on large local files).`,
    to: '/docs#savings',
    link: 'Open calculator',
  },
] as const
</script>

<template>
  <main>
    <!-- Layer 1: Dead-simple Hero (5-second mental model) -->
    <section class="hero desk">
      <div class="wrap">
        <RetroWindow title="README — tinypivot">
          <template #corner>
            <p class="hero-npm mono">
              <DownloadCount class="hero-npm-num" />
              <span class="hero-npm-lbl">npm downloads</span>
            </p>
          </template>
          <div class="hero-grid">
            <div class="hero-copy">
              <p class="label">
                TinyPivot · Local data studio for AI agents
              </p>
              <h1 class="display hero-title">
                Give your AI agent <em>a real data studio.</em>
              </h1>
              <p class="lede">
                Ask Claude, Cursor, or Codex about any CSV, Parquet, or SQL database.
                TinyPivot runs the queries locally, renders real charts and pivot tables,
                and opens a live Studio beside your agent so you can check every number.
              </p>
              <div id="install" class="hero-install">
                <p class="hero-install-k mono">
                  One command · works with every major AI agent
                </p>
                <CopyCommand source="hero" />
                <MobileInstallEmail source="hero" framed />
                <ul class="facts" aria-label="At a glance">
                  <li v-for="fact in facts" :key="fact">
                    {{ fact }}
                  </li>
                  <li>
                    <a href="#install-options" class="hero-more-link">All install options ↓</a>
                  </li>
                </ul>
                <p class="hero-ui-strip">
                  <span class="hero-ui-k mono">React &amp; Vue 3 UI</span>
                  <span class="hero-ui-copy">Need a data grid &amp; pivot table in your app?</span>
                  <span class="hero-ui-links">
                    <router-link to="/ui#demo" class="text-link">Live demo →</router-link>
                    <router-link to="/pricing?product=ui" class="text-link">Pro from $49 once →</router-link>
                  </span>
                </p>
              </div>
            </div>
            <div class="hero-side">
              <HeroCharts class="hero-charts" />
            </div>
          </div>
        </RetroWindow>
      </div>
    </section>

    <!-- Layer 2: How it works in 3 plain steps -->
    <section class="block caps-section" aria-labelledby="how-title">
      <div class="wrap">
        <header class="section-head">
          <p class="label">
            How it works
          </p>
          <h2 id="how-title" class="heading">
            From question to verified chart <em>in three steps.</em>
          </h2>
        </header>
        <ol class="caps">
          <li v-for="step in steps" :key="step.n" class="cap">
            <span class="cap-n mono">{{ step.n }}</span>
            <h3 class="cap-title">
              {{ step.title }}
            </h3>
            <p class="cap-body">
              {{ step.body }}
            </p>
          </li>
        </ol>
      </div>
    </section>

    <!-- Layer 3: Interactive showcase (tabbed instead of stacked) -->
    <section id="studio" class="block reel" aria-labelledby="reel-title">
      <div class="wrap studio-stack">
        <div class="showcase-head-row">
          <header class="section-head">
            <p class="label">
              See it in action
            </p>
            <h2 id="reel-title" class="heading">
              Answers in chat, <em>charts &amp; SQL one click away.</em>
            </h2>
          </header>
          <div class="showcase-tabs" role="tablist" aria-label="Demo view">
            <button
              type="button"
              role="tab"
              class="showcase-tab mono"
              :class="{ active: showcaseTab === 'studio' }"
              :aria-selected="showcaseTab === 'studio'"
              @click="showcaseTab = 'studio'"
            >
              Interactive Studio
            </button>
            <button
              type="button"
              role="tab"
              class="showcase-tab mono"
              :class="{ active: showcaseTab === 'sessions' }"
              :aria-selected="showcaseTab === 'sessions'"
              @click="showcaseTab = 'sessions'"
            >
              Recorded agent sessions
            </button>
          </div>
        </div>

        <StudioShowcase v-if="showcaseTab === 'studio'" />
        <RetroWindow v-else title="tinypivot — recorded sessions" flush>
          <HarnessReel />
        </RetroWindow>
      </div>
    </section>

    <!-- Story pages: infographics drawn live, each in a theme that suits its subject -->
    <section id="stories" class="block stories-section" aria-labelledby="stories-title">
      <div class="wrap">
        <header class="section-head">
          <p class="label">
            Story pages
          </p>
          <h2 id="stories-title" class="heading">
            Ask why. <em>Get the front page.</em>
          </h2>
          <p class="lede">
            Your agent picks the story. TinyPivot works out the numbers from your rows and draws the page, in any of its themes.
          </p>
        </header>
        <StoryPages />
      </div>
    </section>

    <!-- Layer 4: Peel the onion — measured proof + expandable model benchmarks -->
    <section id="savings" class="block savings" aria-labelledby="savings-title">
      <div class="wrap savings-stack">
        <header class="section-head savings-head">
          <p class="label">
            Why it beats bare Python &amp; raw prompts
          </p>
          <h2 id="savings-title" class="heading">
            More accurate, faster, <em>and cheaper to run.</em>
          </h2>
        </header>

        <div class="proof-strip">
          <router-link v-for="stat in proofStats" :key="stat.kicker" :to="stat.to" class="proof-stat">
            <p class="label proof-kicker">
              {{ stat.kicker }}
            </p>
            <p class="mono proof-val">
              {{ stat.value }}
            </p>
            <p class="proof-detail">
              {{ stat.detail }}
            </p>
            <span class="text-link">{{ stat.link }} →</span>
          </router-link>
        </div>

        <div class="peel-controls">
          <button
            type="button"
            class="btn"
            :aria-expanded="showModelBenchmarks"
            @click="showModelBenchmarks = !showModelBenchmarks"
          >
            {{ showModelBenchmarks ? 'Hide 5-model benchmark breakdown ↑' : 'Compare all 5 models & benchmarks ↓' }}
          </button>
          <router-link to="/whitepaper" class="text-link">
            Read the full white paper (web &amp; PDF) →
          </router-link>
        </div>

        <div v-if="showModelBenchmarks" id="small-models" class="peel-panel">
          <StatHighlights class="small-highlights" :items="modelHighlights" />
          <ModelComparisonChart />
          <p class="small-foot">
            Same {{ TRUST_BENCH_TOTALS.tasksPerModel }} tasks run once bare and once with TinyPivot Pro across
            {{ TRUST_BENCH_TOTALS.models }} models. Small &amp; open-weight models gain the most because TinyPivot handles
            exact math and trap checks.
            <router-link to="/whitepaper#internal" class="text-link">
              Every run, task &amp; prompt →
            </router-link>
          </p>
        </div>
      </div>
    </section>

    <!-- Direct Warehouse Connections -->
    <section id="warehouses" class="block warehouses" aria-labelledby="warehouses-title">
      <div class="wrap">
        <header class="section-head">
          <p class="label">
            Direct warehouse connections · Pro ($49 once)
          </p>
          <h2 id="warehouses-title" class="heading">
            Query where the data lives. <em>Skip the export.</em>
          </h2>
          <p class="lede">
            Connect directly to BigQuery, Snowflake, Postgres, Databricks, ClickHouse, or MySQL — or point at local CSV, Parquet, and Excel files.
          </p>
        </header>
        <DirectConnections />
      </div>
    </section>

    <TestimonialCarousel />

    <!-- Closing install & subtle secondary product link -->
    <section id="install-options" class="block closing desk" aria-labelledby="closing-title">
      <div class="wrap closing-grid">
        <RetroWindow title="install.sh">
          <div class="closing-stack">
            <h2 id="closing-title" class="heading">
              Install once. <em>Every agent gets it.</em>
            </h2>
            <InstallBox source="closing" />
          </div>
        </RetroWindow>

        <p class="ui-callout">
          <strong>Building a React or Vue 3 app?</strong>
          TinyPivot also ships as a lightweight data grid, pivot table, chart builder, and AI analyst — free to ship, one-time Pro licenses from $49.
          <span class="ui-callout-links">
            <router-link to="/ui#demo" class="text-link">
              Try the UI library demo →
            </router-link>
            <router-link to="/pricing?product=ui" class="text-link">
              UI Pro ($49 once) →
            </router-link>
          </span>
        </p>
      </div>
    </section>
  </main>
</template>

<style scoped>
.hero {
  padding: 20px 0 32px;
}

.closing :deep(.install) {
  box-shadow: none;
}

.hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 28px;
}

.hero-copy {
  display: grid;
  gap: 16px;
  align-content: start;
}

.hero-side {
  display: grid;
  align-content: start;
}

.hero-title {
  font-size: clamp(2.25rem, 6.2vw, 3.05rem);
  line-height: 1.03;
}

.hero-title em {
  display: block;
}

.hero .lede {
  font-size: 1.04rem;
  line-height: 1.62;
  max-width: 38rem;
}

.hero-npm {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  white-space: nowrap;
}

.hero-npm-num {
  font-size: 0.82rem;
  font-weight: 700;
}

.hero-npm-lbl {
  font-size: 0.6rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.8;
}

.hero-install {
  display: grid;
  gap: 10px;
  margin-top: 6px;
}

.hero-install-k {
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--accent);
}

.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  margin-top: 6px;
  list-style: none;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--ink-muted);
}

.facts li::before {
  content: '✓ ';
  color: var(--accent);
}

.facts li:last-child::before {
  content: '';
}

.hero-more-link {
  color: var(--accent);
  text-underline-offset: 3px;
}

.section-head {
  display: grid;
  gap: 10px;
  max-width: 42rem;
  margin-bottom: 28px;
}

.caps-section,
.stories-section,
.warehouses {
  border-top: var(--line);
}

.caps {
  display: grid;
  list-style: none;
  border-top: var(--line);
}

.cap {
  display: grid;
  grid-template-columns: 2.5rem 1fr;
  gap: 4px 12px;
  padding: 22px 0;
  border-bottom: var(--line);
}

.cap-n {
  grid-row: span 2;
  padding-top: 6px;
  font-size: 0.78rem;
  color: var(--accent);
}

.cap-title {
  font-family: var(--font-display);
  font-size: 1.65rem;
  font-weight: 400;
  line-height: 1.12;
}

.cap-body {
  color: var(--ink-muted);
  line-height: 1.55;
}

.studio-stack {
  display: grid;
  gap: 24px;
}

.showcase-head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}

.showcase-head-row .section-head {
  margin-bottom: 0;
}

.showcase-tabs {
  display: inline-flex;
  border: var(--line);
  background: var(--paper);
  box-shadow: var(--shadow-sm);
}

.showcase-tab {
  padding: 8px 14px;
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  font-size: 0.76rem;
  font-weight: 600;
  cursor: pointer;
}

.showcase-tab + .showcase-tab {
  border-left: var(--line);
}

.showcase-tab.active {
  background: var(--ink);
  color: var(--paper);
}

.savings {
  border-top: var(--line);
}

.savings-stack {
  display: grid;
  gap: 22px;
}

.savings-head {
  margin-bottom: 0;
}

.proof-strip {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}

.proof-stat {
  display: grid;
  gap: 8px;
  align-content: start;
  padding: 18px 20px;
  border: var(--line);
  background: var(--paper);
  box-shadow: var(--shadow-sm);
  text-decoration: none;
  color: inherit;
}

.proof-stat:hover {
  background: var(--ledger);
}

.proof-kicker {
  margin: 0;
}

.proof-val {
  margin: 0;
  font-size: 1.65rem;
  font-weight: 700;
  color: var(--ink);
  line-height: 1.1;
}

.proof-detail {
  margin: 0;
  font-size: 0.88rem;
  line-height: 1.5;
  color: var(--ink-muted);
}

.peel-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
}

.peel-panel {
  display: grid;
  gap: 16px;
  padding-top: 8px;
}

.small-highlights {
  margin-bottom: 4px;
}

.small-foot {
  margin: 0;
  max-width: 52rem;
  font-size: 0.86rem;
  line-height: 1.5;
  color: var(--ink-muted);
}

.text-link {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--accent);
  text-underline-offset: 4px;
}

.closing {
  margin-top: 8px;
  border-top: var(--line);
  border-bottom: 0;
}

.closing-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  max-width: 800px;
}

.closing-stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
}

.ui-callout {
  margin: 0;
  padding: 14px 18px;
  border: 1px dashed var(--rule);
  background: var(--paper);
  font-size: 0.9rem;
  line-height: 1.5;
  color: var(--ink-muted);
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  align-items: baseline;
}

.ui-callout strong {
  color: var(--ink);
}

.ui-callout-links {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.hero-ui-strip {
  margin: 4px 0 0;
  padding: 10px 12px;
  border-top: 1px dashed var(--rule);
  background: var(--paper-raised);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  font-size: 0.88rem;
  line-height: 1.45;
  color: var(--ink-muted);
}

.hero-ui-k {
  padding: 2px 6px;
  border: 1px solid var(--ink);
  background: var(--paper);
  color: var(--ink);
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
}

.hero-ui-links {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px 14px;
}

@media (min-width: 768px) {
  .hero {
    padding: 32px 0 48px;
  }

  .hero .lede {
    font-size: 1.12rem;
  }

  .caps {
    grid-template-columns: repeat(3, 1fr);
    gap: 0 32px;
    border-top: 0;
  }

  .cap {
    grid-template-columns: 1fr;
    align-content: start;
    gap: 10px;
    padding: 24px 0 0;
    border-top: var(--line);
    border-bottom: 0;
  }

  .cap-n {
    grid-row: auto;
    padding-top: 0;
  }

  .proof-strip {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 18px;
  }
}

@media (min-width: 1024px) {
  .hero-grid {
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
    align-items: center;
    gap: 44px;
  }
}
</style>
