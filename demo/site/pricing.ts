/**
 * Single source of truth for plans shown on /pricing.
 * Option ids are the `plan` values accepted by /api/create-checkout.
 */

export const MCP_FIRST_SEAT_PRICE = 49
export const MCP_EXTRA_SEAT_PRICE = 44
export const MCP_MAX_SEATS = 100

export function computeMcpSeatPricing(rawSeats: number): {
  seats: number
  total: number
  savings: number
  perSeatAvg: number
} {
  const seats = Math.max(1, Math.min(MCP_MAX_SEATS, Math.floor(Number.isFinite(rawSeats) ? rawSeats : 1)))
  const total = MCP_FIRST_SEAT_PRICE + Math.max(0, seats - 1) * MCP_EXTRA_SEAT_PRICE
  const fullPrice = seats * MCP_FIRST_SEAT_PRICE
  return {
    seats,
    total,
    savings: fullPrice - total,
    perSeatAvg: Math.round((total / seats) * 100) / 100,
  }
}

export interface BillingOption {
  id: string
  label: string
  price: string
  period: string
  note: string
}

export interface SeatPricingConfig {
  firstSeat: number
  extraSeat: number
  maxSeats: number
  presets: number[]
}

export type PlanAction
  = | { kind: 'checkout' }
    | { kind: 'link', to: string, label: string }

export interface Plan {
  id: string
  name: string
  featured?: boolean
  options: BillingOption[]
  defaultOptionId: string
  seatPricing?: SeatPricingConfig
  /** One line on who the plan is for, shown under its name. */
  tagline?: string
  lead?: string
  features: string[]
  /** A measured result that backs the plan, linked to its evidence. */
  proof?: { text: string, to: string }
  action: PlanAction
}

export type Product = 'mcp' | 'ui'

const freeOption = (note: string): BillingOption => ({ id: 'free', label: 'Free', price: '$0', period: 'forever', note })

export const plans: Record<Product, Plan[]> = {
  mcp: [
    {
      id: 'mcp-free',
      name: 'TinyPivot Free',
      tagline: 'For local CSV, Excel, Parquet and JSON analysis, with no row cap.',
      options: [freeOption('No signup, no API key, no trial clock.')],
      defaultOptionId: 'free',
      features: [
        'Unlimited rows from CSV, Excel, Parquet and JSON files',
        'Charts, pivots and the Studio, with the SQL behind every number',
        'Basic SQL checks, dialect repair hints & 3 free deep-audit trap previews',
        'Two one-step analyses: explain a change, and A/B test',
        'Offline HTML report export',
      ],
      action: { kind: 'link', to: '/#install', label: 'Install TinyPivot Free' },
    },
    {
      id: 'mcp-pro',
      name: 'TinyPivot Pro',
      featured: true,
      tagline: 'Pay once per machine. No subscription. 10% off every additional seat.',
      options: [
        {
          id: 'mcp_pro',
          label: 'One-time',
          price: `$${MCP_FIRST_SEAT_PRICE}`,
          period: 'once · 1 machine',
          note: 'Pay once for all v1.x updates. Works offline after activation.',
        },
      ],
      defaultOptionId: 'mcp_pro',
      seatPricing: {
        firstSeat: MCP_FIRST_SEAT_PRICE,
        extraSeat: MCP_EXTRA_SEAT_PRICE,
        maxSeats: MCP_MAX_SEATS,
        presets: [1, 3, 5, 10],
      },
      lead: 'Everything in Free, plus',
      features: [
        'Direct read-only warehouse connections: BigQuery, Snowflake, Databricks, ClickHouse, MySQL & Postgres',
        'Unlimited deep trap audits that catch join fan-out, half-finished periods, dropped NULLs, mixed currencies and outliers with SQL fix hints',
        'The full statistics shelf in one step each: SRM + Holm-Bonferroni A/B tests, controlled regression, right-censored cohorts, seasonal anomalies',
        'Memory that learns your data between sessions, plus 1-call deep warehouse trap profiling',
        'Formatted Excel (.xlsx) and white-label HTML exports, all 13 themes, cell drill-through and 9+ aggregations',
      ],
      proof: { text: 'In our tests, every model reached 100% correct with Pro', to: '/whitepaper#internal' },
      action: { kind: 'checkout' },
    },
  ],
  ui: [
    {
      id: 'ui-free',
      name: 'TinyPivot Free',
      tagline: 'A real data grid and pivot table for your app, free to ship.',
      options: [freeOption('For React and Vue 3 apps. No signup.')],
      defaultOptionId: 'free',
      features: [
        'Data grid: sort, filter, search, resize, paginate',
        'Pivot table (sum) with row and column totals',
        'Calculated fields and formula builder',
        'CSV export, clipboard, keyboard navigation',
      ],
      action: { kind: 'link', to: '/ui#quickstart', label: 'Install TinyPivot Free' },
    },
    {
      id: 'ui-pro',
      name: 'TinyPivot Pro',
      featured: true,
      tagline: 'Give your users the analysis they keep asking for.',
      options: [
        { id: 'single', label: '1 app', price: '$49', period: 'once', note: '1 developer, 1 React or Vue app.' },
        { id: 'unlimited', label: 'Unlimited apps', price: '$149', period: 'once', note: '1 developer, unlimited apps.' },
        { id: 'team', label: '10 devs', price: '$399', period: 'once', note: 'Up to 10 developers, unlimited apps.' },
      ],
      defaultOptionId: 'single',
      lead: 'Everything in Free, plus',
      features: [
        '9+ aggregations and drill-through to the rows behind any cell',
        'Chart builder (6 chart types)',
        'AI Data Analyst: your users ask in plain English, using your own model key',
        'Formatted Excel (.xlsx) export, no watermark',
      ],
      action: { kind: 'checkout' },
    },
  ],
}

export const licenseNote = 'Already have a React/Vue library key (TP-PRO…)? It keeps working in your apps. TinyPivot MCP uses its own keys (TP-MCP…).'

/** Objections a buyer has before paying for the agent sidecar. Every answer is backed by the docs or the product. */
export const mcpFaq = [
  {
    q: 'Is there any subscription?',
    a: 'No. TinyPivot MCP Pro is $49 once for your first machine and $44 (10% off) for every additional machine. Your license covers every v1.x update with no recurring bill.',
  },
  {
    q: 'How does per-machine licensing work?',
    a: 'When you run init --license=YOUR_KEY on a machine, TinyPivot activates that machine once and stores a signed offline token locally — so it keeps working offline forever after. Buying multiple seats issues one shared key covering that many machines.',
  },
  {
    q: 'What if I buy a new laptop or wipe my machine?',
    a: 'Run "npx @smallwebco/tinypivot-mcp@latest deactivate" on the old machine to free its seat immediately. If a machine dies or is wiped before you deactivate, inactive slots are automatically released after 30 days.',
  },
  {
    q: 'Does my data leave my computer?',
    a: 'No. Your files are read on your machine with DuckDB, and the agent sees query results, not your raw files. The only thing sent anywhere is a small anonymous usage ping, which you can switch off.',
    link: { label: 'Privacy details', to: '/docs#privacy' },
  },
  {
    q: 'Which agents does it work with?',
    a: 'Claude Code, Claude Desktop, Cursor, Codex, Antigravity, OpenCode and pi. One command sets up every one of them on your machine.',
    link: { label: 'Setup guide', to: '/docs#setup' },
  },
  {
    q: 'Does it help smaller or local models?',
    a: 'Most of all. In our tests a small model on a Mac went from 78% to 100% correct, and open-weight DeepSeek V4.1 reached 100% with 30% fewer turns. Claude Haiku matched Opus for under 4% of what Opus cost on its own, which makes a cheap model or subagent a real option for data work.',
    link: { label: 'See the results', to: '/whitepaper#internal' },
  },
  {
    q: 'Is Free a cut-down trial?',
    a: 'No. Free has no row limit and no time limit on local files, plus 3 free deep-audit trap previews so you can see the Trust Layer catch a real mistake before paying.',
  },
  {
    q: 'How do I know the checks actually help?',
    a: 'We published the method and every result: 18 tasks across 5 models, plus two independent benchmarks from MIT and Adyen, including where TinyPivot made no difference.',
    link: { label: 'Read the white paper', to: '/whitepaper' },
  },
] as const
