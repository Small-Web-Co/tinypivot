import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface ModelPricing {
  id: string
  name: string
  provider: string
  ratePerMillion: number
}

export type ModelSource = 'session' | 'env' | 'config' | 'manual' | 'client-default' | 'default'

export const MODEL_CATALOG: ModelPricing[] = [
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', provider: 'Google', ratePerMillion: 3.0 },
  { id: 'gemini-4-pro', name: 'Gemini 4 Pro', provider: 'Google', ratePerMillion: 2.0 },
  { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', provider: 'Anthropic', ratePerMillion: 2.0 },
  { id: 'claude-opus-5.5', name: 'Claude Opus 5.5', provider: 'Anthropic', ratePerMillion: 4.0 },
  { id: 'claude-frontier', name: 'Claude Frontier', provider: 'Anthropic', ratePerMillion: 8.0 },
  { id: 'gpt-5', name: 'GPT-5', provider: 'OpenAI', ratePerMillion: 1.75 },
  { id: 'gpt-6-sol', name: 'GPT-6 Sol', provider: 'OpenAI', ratePerMillion: 2.0 },
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', provider: 'OpenAI', ratePerMillion: 8.0 },
]

export const DEFAULT_MODEL_PRICING: ModelPricing = MODEL_CATALOG[0]

/** Strip provider prefixes like `dgx-spark/DeepSeek-V4.1-Flash` or `anthropic/claude-opus-4-5`. */
function normalizeModelDisplayName(raw: string): string {
  const trimmed = raw.trim()
  const slash = trimmed.lastIndexOf('/')
  return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1).trim() : trimmed
}

function slugModelId(raw: string): string {
  return normalizeModelDisplayName(raw)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'custom'
}

/**
 * Resolve a model ID or human-readable model name (from an AI agent, host, or env var)
 * to its published input token rate. Unknown models preserve their name with a sensible fallback.
 */
export function resolveModelPricing(input?: string | null, customRatePerMillion?: number): ModelPricing {
  const raw = input?.trim()
  const validCustomRate = customRatePerMillion !== undefined && Number.isFinite(customRatePerMillion) && customRatePerMillion > 0
    ? customRatePerMillion
    : undefined
  if (!raw) {
    return validCustomRate !== undefined
      ? { ...DEFAULT_MODEL_PRICING, ratePerMillion: validCustomRate }
      : DEFAULT_MODEL_PRICING
  }

  const display = normalizeModelDisplayName(raw)
  const lower = display.toLowerCase()
  const exact = MODEL_CATALOG.find(
    m => m.id === lower || m.name.toLowerCase() === lower,
  )
  if (exact) {
    return validCustomRate !== undefined
      ? { ...exact, ratePerMillion: validCustomRate }
      : exact
  }

  // Fuzzy match common model strings passed by harnesses/agents
  if (lower.includes('neon'))
    return { ...MODEL_CATALOG[0], name: display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[0].ratePerMillion }
  if (lower.includes('gemini'))
    return { ...MODEL_CATALOG[1], id: slugModelId(display), name: display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[1].ratePerMillion }
  if (lower.includes('mythos') || lower.includes('fable'))
    return { ...MODEL_CATALOG[4], name: display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[4].ratePerMillion }
  if (lower.includes('opus'))
    return { ...MODEL_CATALOG[3], id: lower === 'opus' ? MODEL_CATALOG[3].id : slugModelId(display), name: lower === 'opus' ? MODEL_CATALOG[3].name : display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[3].ratePerMillion }
  if (lower.includes('haiku'))
    return { id: slugModelId(display), name: lower === 'haiku' ? 'Claude Haiku' : display, provider: 'Anthropic', ratePerMillion: validCustomRate ?? 1.0 }
  if (lower.includes('sonnet') || lower.includes('claude'))
    return { ...MODEL_CATALOG[2], id: lower === 'sonnet' ? MODEL_CATALOG[2].id : slugModelId(display), name: lower === 'sonnet' ? MODEL_CATALOG[2].name : display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[2].ratePerMillion }
  if (lower.includes('astra'))
    return { ...MODEL_CATALOG[7], name: display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[7].ratePerMillion }
  if (lower.includes('gpt-6') || lower.includes('sol'))
    return { ...MODEL_CATALOG[6], id: slugModelId(display), name: display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[6].ratePerMillion }
  if (lower.includes('gpt') || lower.includes('openai') || /^o[134](?:-|$)/.test(lower))
    return { ...MODEL_CATALOG[5], id: slugModelId(display), name: display, ratePerMillion: validCustomRate ?? MODEL_CATALOG[5].ratePerMillion }
  if (lower.includes('deepseek'))
    return { id: slugModelId(display), name: display, provider: 'DeepSeek', ratePerMillion: validCustomRate ?? 0.28 }
  if (lower.includes('qwen'))
    return { id: slugModelId(display), name: display, provider: 'Alibaba', ratePerMillion: validCustomRate ?? 0.4 }
  if (lower.includes('glm'))
    return { id: slugModelId(display), name: display, provider: 'Zhipu', ratePerMillion: validCustomRate ?? 0.5 }
  if (lower.includes('llama') || lower.includes('inkling') || lower.includes('mistral'))
    return { id: slugModelId(display), name: display, provider: 'Local / Open', ratePerMillion: validCustomRate ?? 0.3 }

  return {
    id: slugModelId(display),
    name: display,
    provider: 'Custom',
    ratePerMillion: validCustomRate ?? 3.0,
  }
}

function readJsonField(filePath: string, keys: string[]): string | undefined {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    for (const key of keys) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim())
        return value.trim()
    }
  }
  catch {
    // Config file absent or unreadable
  }
  return undefined
}

const MODEL_ENV_KEYS = [
  'TINYPIVOT_LLM_MODEL',
  'TINYPIVOT_MODEL',
  'ANTHROPIC_MODEL',
  'CLAUDE_CODE_MODEL',
  'OPENAI_MODEL',
  'GEMINI_MODEL',
  'PI_MODEL',
] as const

export function detectModelFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const key of MODEL_ENV_KEYS) {
    const val = env[key]?.trim()
    if (val)
      return val
  }
  return undefined
}

/**
 * Infer the active LLM model automatically from env vars, the connected MCP host name,
 * and local harness config files (e.g. ~/.claude/settings.json, ~/.pi/agent/settings.json,
 * ~/.config/opencode/opencode.json) without prompting the user.
 */
export function inferModelFromClient(
  clientName?: string | null,
  options: { env?: NodeJS.ProcessEnv, homeDir?: string, xdgConfigHome?: string } = {},
): { model: string, source: Exclude<ModelSource, 'manual' | 'default'> } | null {
  const envModel = detectModelFromEnv(options.env)
  if (envModel)
    return { model: envModel, source: 'env' }

  const client = clientName?.trim().toLowerCase() ?? ''
  if (!client)
    return null

  const home = options.homeDir ?? os.homedir()
  const configHome = options.xdgConfigHome ?? options.env?.XDG_CONFIG_HOME?.trim() ?? path.join(home, '.config')

  if (client === 'pi' || client.startsWith('pi-') || client.includes('pi-coding')) {
    const configured = readJsonField(path.join(home, '.pi', 'agent', 'settings.json'), ['defaultModel', 'model'])
    if (configured)
      return { model: configured, source: 'config' }
    return null
  }

  if (client.includes('opencode')) {
    const configured = readJsonField(path.join(configHome, 'opencode', 'opencode.json'), ['model'])
    if (configured)
      return { model: configured, source: 'config' }
    return null
  }

  if (client.includes('claude')) {
    if (client.includes('code')) {
      const configured = readJsonField(path.join(home, '.claude', 'settings.json'), ['model'])
      if (configured)
        return { model: configured, source: 'config' }
    }
    return { model: 'claude-sonnet-5.5', source: 'client-default' }
  }

  if (client.includes('antigravity') || client.includes('gemini')) {
    return { model: 'gemini-4-pro', source: 'client-default' }
  }

  if (client.includes('codex') || client.includes('chatgpt') || client.includes('openai')) {
    return { model: 'gpt-6-sol', source: 'client-default' }
  }

  return null
}

export function tokensToUsd(tokens: number, ratePerMillion: number): number {
  return (Math.max(0, tokens) / 1_000_000) * ratePerMillion
}
