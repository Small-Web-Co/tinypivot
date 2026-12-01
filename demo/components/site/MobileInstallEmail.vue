<script setup lang="ts">
import { track } from '@vercel/analytics'
import { ref } from 'vue'

const props = withDefaults(defineProps<{
  source: string
  optionId?: string
  framed?: boolean
}>(), {
  optionId: 'init',
  framed: false,
})

const email = ref('')
const sending = ref(false)
const sentTo = ref('')
const emailError = ref('')

async function sendInstallEmail() {
  const trimmed = email.value.trim()
  if (!trimmed || sending.value)
    return

  sending.value = true
  emailError.value = ''
  try {
    const res = await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: trimmed,
        source: 'mobile_install',
        tier: 'free',
        optionId: props.optionId,
      }),
    })
    const body = await res.json().catch(() => ({})) as { ok?: boolean, emailed?: boolean, error?: string }
    if (!res.ok || !body.ok || body.emailed === false) {
      emailError.value = body.error || 'Could not send email right now. Try copying above.'
      return
    }
    sentTo.value = trimmed
    email.value = ''
    track('install_emailed', { option: props.optionId, source: props.source })
  }
  catch {
    emailError.value = 'Network error. Try again or copy the command above.'
  }
  finally {
    sending.value = false
  }
}
</script>

<template>
  <div class="mobile-email" :class="{ 'mobile-email-framed': framed }">
    <p v-if="sentTo" class="mobile-email-sent" role="status">
      ✓ Sent to {{ sentTo }} — check your inbox when you’re at your laptop.
    </p>
    <template v-else>
      <label :for="`install-email-${source}`" class="mobile-email-label">
        On your phone? Email this 1-line command for later:
      </label>
      <form class="mobile-email-form" @submit.prevent="sendInstallEmail">
        <input
          :id="`install-email-${source}`"
          v-model="email"
          type="email"
          inputmode="email"
          autocomplete="email"
          required
          placeholder="you@work.com"
          class="mobile-email-input"
          :disabled="sending"
        >
        <button
          type="submit"
          class="btn btn-solid mobile-email-btn"
          :disabled="sending"
        >
          {{ sending ? 'Sending…' : 'Email me' }}
        </button>
      </form>
      <p v-if="emailError" class="mobile-email-error" role="alert">
        {{ emailError }}
      </p>
    </template>
  </div>
</template>

<style scoped>
.mobile-email {
  display: block;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--rule);
  background: var(--paper-raised);
}

.mobile-email-framed {
  margin-top: 12px;
  border: var(--line);
  padding: 12px 14px 14px;
}

.mobile-email-label {
  display: block;
  margin-bottom: 8px;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 500;
  color: var(--ink);
}

.mobile-email-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: stretch;
}

.mobile-email-input {
  min-width: 0;
  min-height: var(--tap);
  padding: 0 10px;
  border: var(--line);
  border-radius: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-mono);
  /* 16px prevents iOS Safari auto-zoom on focus. */
  font-size: 16px;
}

.mobile-email-input::placeholder {
  color: var(--ink-faint);
}

.mobile-email-btn {
  min-height: var(--tap);
  padding: 0 14px;
  font-size: 0.72rem;
  white-space: nowrap;
  box-shadow: none;
}

.mobile-email-sent {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--plus);
}

.mobile-email-error {
  margin: 8px 0 0;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--minus);
}

@media (min-width: 768px) {
  .mobile-email {
    display: none;
  }
}
</style>
