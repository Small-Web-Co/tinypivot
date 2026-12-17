<script setup lang="ts">
import type { Plan } from '../../site/pricing'
import { computed, ref } from 'vue'
import { computeMcpSeatPricing } from '../../site/pricing'
import SegmentedControl from './SegmentedControl.vue'

const props = defineProps<{
  plan: Plan
  pendingPlan: string | null
}>()

const emit = defineEmits<{ checkout: [optionId: string, seats?: number] }>()

const optionId = ref(props.plan.defaultOptionId)
const seats = ref(1)
const option = computed(() => props.plan.options.find(o => o.id === optionId.value) ?? props.plan.options[0])
const billingChoices = computed(() => props.plan.options.map(o => ({ value: o.id, label: o.label })))
const isPending = computed(() => props.pendingPlan === option.value.id)

const seatQuote = computed(() => props.plan.seatPricing ? computeMcpSeatPricing(seats.value) : null)

const displayPrice = computed(() => seatQuote.value ? `$${seatQuote.value.total}` : option.value.price)
const displayPeriod = computed(() => {
  if (!seatQuote.value)
    return option.value.period
  return seatQuote.value.seats === 1
    ? 'once · 1 machine'
    : `once · ${seatQuote.value.seats} machines`
})
const displayNote = computed(() => {
  if (!seatQuote.value)
    return option.value.note
  if (seatQuote.value.seats === 1)
    return 'Pay once for all v1.x updates. Works offline after activation.'
  const extra = seatQuote.value.seats - 1
  return `Save $${seatQuote.value.savings} (10% off ${extra} extra ${extra === 1 ? 'seat' : 'seats'}). One key covers ${seatQuote.value.seats} machines.`
})
const ctaLabel = computed(() => {
  if (isPending.value)
    return 'Opening checkout…'
  if (seatQuote.value && seatQuote.value.seats > 1)
    return `Get ${props.plan.name} (${seatQuote.value.seats} machines) · ${displayPrice.value}`
  return `Get ${props.plan.name} · ${displayPrice.value}`
})

function setSeats(next: number) {
  const max = props.plan.seatPricing?.maxSeats ?? 100
  seats.value = Math.max(1, Math.min(max, Math.floor(Number.isFinite(next) ? next : 1)))
}

function onSeatInput(event: Event) {
  const raw = (event.target as HTMLInputElement).value
  const parsed = Number.parseInt(raw, 10)
  if (Number.isFinite(parsed))
    setSeats(parsed)
}
</script>

<template>
  <article class="plan" :class="{ featured: plan.featured }">
    <header class="plan-head">
      <h3 class="plan-name">
        {{ plan.name }}
      </h3>
      <span v-if="plan.featured" class="plan-flag">Most picked</span>
    </header>
    <p v-if="plan.tagline" class="plan-tagline">
      {{ plan.tagline }}
    </p>

    <SegmentedControl
      v-if="plan.options.length > 1"
      v-model="optionId"
      :options="billingChoices"
      :label="`${plan.name} billing`"
    />

    <div v-if="plan.seatPricing" class="seat-picker">
      <div class="seat-picker-row">
        <label :for="`seats-${plan.id}`" class="seat-label">Machines</label>
        <div class="seat-stepper">
          <button
            type="button"
            class="seat-step-btn"
            aria-label="Decrease machines"
            :disabled="seats <= 1"
            @click="setSeats(seats - 1)"
          >
            −
          </button>
          <input
            :id="`seats-${plan.id}`"
            type="number"
            min="1"
            :max="plan.seatPricing.maxSeats"
            :value="seats"
            class="seat-input"
            aria-label="Number of machine licenses"
            @input="onSeatInput"
            @blur="setSeats(seats)"
          >
          <button
            type="button"
            class="seat-step-btn"
            aria-label="Increase machines"
            :disabled="seats >= plan.seatPricing.maxSeats"
            @click="setSeats(seats + 1)"
          >
            +
          </button>
        </div>
      </div>
      <div class="seat-presets" role="group" aria-label="Seat count presets">
        <button
          v-for="preset in plan.seatPricing.presets"
          :key="preset"
          type="button"
          class="seat-preset"
          :class="{ active: seats === preset }"
          @click="setSeats(preset)"
        >
          {{ preset === 1 ? '1 seat' : `${preset} seats` }}
        </button>
      </div>
    </div>

    <p class="plan-price">
      <span class="plan-amount">{{ displayPrice }}</span>
      <span class="plan-period">{{ displayPeriod }}</span>
    </p>
    <p class="plan-note">
      {{ displayNote }}
    </p>

    <ul class="plan-features">
      <li v-if="plan.lead" class="plan-lead">
        {{ plan.lead }}
      </li>
      <li v-for="feature in plan.features" :key="feature">
        {{ feature }}
      </li>
    </ul>

    <router-link v-if="plan.proof" :to="plan.proof.to" class="plan-proof">
      {{ plan.proof.text }} →
    </router-link>

    <router-link
      v-if="plan.action.kind === 'link'"
      :to="plan.action.to"
      class="btn btn-ghost plan-cta"
    >
      {{ plan.action.label }}
    </router-link>
    <button
      v-else
      type="button"
      class="btn plan-cta"
      :class="plan.featured ? 'btn-solid' : 'btn-ghost'"
      :disabled="pendingPlan !== null"
      @click="emit('checkout', option.id, plan.seatPricing ? seats : undefined)"
    >
      {{ ctaLabel }}
    </button>
  </article>
</template>

<style scoped>
.plan {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 24px 20px;
  border: var(--line);
  background: var(--paper);
}

.featured {
  border-color: var(--ink);
  box-shadow: 6px 6px 0 var(--ink);
}

.plan-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.plan-name {
  font-family: var(--font-display);
  font-size: 2rem;
  font-weight: 400;
  line-height: 1;
}

.plan-flag {
  font-family: var(--font-mono);
  font-size: 0.66rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--accent);
}

.plan-price {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.plan-amount {
  font-family: var(--font-mono);
  font-size: 2.4rem;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.plan-period,
.plan-note {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--ink-muted);
}

.plan-note {
  margin-top: -8px;
}

.plan-features {
  flex: 1;
  display: grid;
  align-content: start;
  gap: 0;
  padding-top: 14px;
  border-top: var(--line);
  list-style: none;
  font-size: 1rem;
}

.plan-features li:not(.plan-lead) {
  padding: 5px 8px 5px 30px;
  text-indent: -22px;
}

.plan-features li:not(.plan-lead):nth-child(odd) {
  background: var(--ledger);
}

.plan-features li:not(.plan-lead)::before {
  content: '+';
  display: inline-block;
  width: 22px;
  text-indent: 0;
  font-family: var(--font-mono);
  color: var(--accent);
}

.plan-lead {
  padding-bottom: 8px;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-faint);
}

.plan-cta {
  width: 100%;
}

.plan-cta:disabled {
  opacity: 0.6;
  cursor: progress;
}
.plan-tagline {
  margin-top: -6px;
  font-size: 0.95rem;
  line-height: 1.4;
  color: var(--ink-muted);
}

.plan-proof {
  display: block;
  padding: 8px 10px;
  border: 1px solid var(--rule);
  background: var(--ledger);
  font-family: var(--font-mono);
  font-size: 0.74rem;
  line-height: 1.4;
  color: #145a39;
  text-decoration: none;
}

.plan-proof:hover {
  text-decoration: underline;
}

.seat-picker {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--rule);
  background: var(--ledger);
}

.seat-picker-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.seat-label {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ink-muted);
}

.seat-stepper {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--ink);
  background: var(--paper);
}

.seat-step-btn {
  width: 30px;
  height: 30px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-family: var(--font-mono);
  font-size: 1rem;
  cursor: pointer;
}

.seat-step-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.seat-input {
  width: 48px;
  height: 30px;
  border: 0;
  border-left: 1px solid var(--rule);
  border-right: 1px solid var(--rule);
  background: var(--paper);
  color: var(--ink);
  text-align: center;
  font-family: var(--font-mono);
  font-size: 0.9rem;
  font-weight: 600;
}

.seat-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.seat-preset {
  padding: 3px 8px;
  border: 1px solid var(--rule);
  background: var(--paper);
  color: var(--ink-muted);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  cursor: pointer;
}

.seat-preset.active {
  border-color: var(--ink);
  background: var(--ink);
  color: var(--paper);
}
</style>
