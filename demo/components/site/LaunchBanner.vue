<script setup lang="ts">
import { onMounted, ref } from 'vue'

const PH_LAUNCH_URL = 'https://www.producthunt.com/products/tinypivot-studio?launch=tinypivot-studio'
const DISMISS_KEY = 'tinypivot-ph-launch-2026-12-01-dismissed'
// Auto-expire right after Tuesday Dec 1 Pacific time (2026-12-02 00:00 PST = 08:00 UTC)
const LAUNCH_ENDS_AT_MS = Date.parse('2026-12-02T08:00:00Z')

const visible = ref(Date.now() < LAUNCH_ENDS_AT_MS)

onMounted(() => {
  if (Date.now() >= LAUNCH_ENDS_AT_MS) {
    visible.value = false
    return
  }
  try {
    if (window.localStorage.getItem(DISMISS_KEY) === '1')
      visible.value = false
  }
  catch {
    // ignore storage restrictions
  }
})

function dismiss() {
  visible.value = false
  try {
    window.localStorage.setItem(DISMISS_KEY, '1')
  }
  catch {
    // ignore storage restrictions
  }
}
</script>

<template>
  <div v-if="visible" class="launch-bar" role="region" aria-label="Product Hunt launch announcement">
    <div class="wrap launch-bar-inner">
      <a
        :href="PH_LAUNCH_URL"
        target="_blank"
        rel="noopener"
        class="launch-bar-link"
      >
        <span class="launch-bar-pill">Product Hunt</span>
        <span class="launch-bar-copy">
          TinyPivot Studio is live on Product Hunt today — check it out &amp; share feedback ↗
        </span>
      </a>
      <button
        type="button"
        class="launch-bar-close"
        aria-label="Dismiss launch banner"
        @click="dismiss"
      >
        ×
      </button>
    </div>
  </div>
</template>

<style scoped>
.launch-bar {
  background: var(--win);
  color: var(--win-ink);
  border-bottom: var(--line);
}

.launch-bar-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 40px;
  padding-top: 6px;
  padding-bottom: 6px;
}

.launch-bar-link {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  line-height: 1.4;
  text-decoration: none;
  color: var(--win-ink);
}

.launch-bar-link:hover .launch-bar-copy {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.launch-bar-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  background: var(--accent);
  color: #ffffff;
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.launch-bar-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border: 1px solid var(--win-rule);
  background: transparent;
  color: var(--win-muted);
  font-family: var(--font-mono);
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
}

.launch-bar-close:hover {
  color: var(--win-ink);
  border-color: var(--win-ink);
}
</style>
