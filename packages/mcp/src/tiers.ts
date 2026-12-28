/**
 * Centralized Free vs. Pro capability map for TinyPivot MCP.
 *
 * Keeping every feature gate in one place makes the Free/Pro boundary 100% fungible —
 * moving any capability between tiers is a single-line change here.
 */

export type Tier = 'free' | 'pro'

export type FeatureKey
  = | 'unlimited_rows'
    | 'direct_warehouses'
    | 'audit_basic'
    | 'audit_deep'
    | 'sql_repair_hints'
    | 'profile_relational'
    | 'recursive_memory'
    | 'analyze_basic'
    | 'analyze_pro'
    | 'claim_gate'
    | 'white_label_export'
    | 'unlimited_reports'

/**
 * Current Free vs. Pro split:
 * - Free includes unlimited local rows (CSV, Excel, Parquet, JSON — always accurate, never truncated),
 *   core SQL guardrails (non-additive warnings, zero-row case hints, dialect SQL repair),
 *   3 free deep-audit trap previews, `analyze` explain_change & basic ab_test,
 *   Studio IDE + Lineage, and offline HTML export (with a subtle TinyPivot footer),
 *   and one saved report, run as often as you like.
 * - Pro ($49 once for 1st machine, $44 each additional — no subscription) unlocks direct read-only
 *   warehouse connections (BigQuery, Snowflake, Databricks, ClickHouse, MySQL, Postgres), the full
 *   Trust Layer (unlimited deep relational/statistical audits, 1-call deep trap profiling, Recursive
 *   Data Memory, closed-loop claim verification), full `analyze` stats shelf (SRM + Holm-Bonferroni,
 *   controlled multivariate regression, right-censored cohorts, seasonal anomaly/change-point
 *   detection), all 13 themes, drill-through, 9+ aggregations, white-label HTML / Excel exports, and
 *   any number of saved reports.
 */
export const FEATURE_TIERS: Record<FeatureKey, Tier> = {
  unlimited_rows: 'free',
  direct_warehouses: 'pro',
  audit_basic: 'free',
  sql_repair_hints: 'free',
  analyze_basic: 'free',
  audit_deep: 'pro',
  profile_relational: 'pro',
  recursive_memory: 'pro',
  analyze_pro: 'pro',
  claim_gate: 'pro',
  white_label_export: 'pro',
  unlimited_reports: 'pro',
}

export function hasFeature(isPro: boolean, feature: FeatureKey): boolean {
  return FEATURE_TIERS[feature] === 'free' || isPro
}
