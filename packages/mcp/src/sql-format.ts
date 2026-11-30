import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compactSqlInLists } from './sql-in-list.js'

/**
 * SQL formatting with SQLFluff, when this machine has it: `sqlfluff` on the PATH, or the copy uv
 * keeps in its cache (`uvx --offline`, so nothing is ever downloaded). TINYPIVOT_SQLFLUFF names
 * another executable, or `off`. Only layout and capitalisation rules run, so formatting never
 * changes what a query means. Without SQLFluff the Studio formats in the browser instead.
 */

export type SqlFormatter = (sql: string, dialect?: string) => Promise<string | null>

const ALLOWED_DIALECTS = new Set([
  'duckdb',
  'snowflake',
  'bigquery',
  'postgres',
  'databricks',
  'clickhouse',
  'mysql',
  'ansi',
])

const TOOL_DIALECTS: Record<string, string> = {
  query_snowflake: 'snowflake',
  query_bigquery: 'bigquery',
  query_postgres: 'postgres',
  query_databricks: 'databricks',
  query_clickhouse: 'clickhouse',
  query_mysql: 'mysql',
}

/** Maps a TinyPivot MCP tool name to the matching SQLFluff dialect (defaults to `duckdb`). */
export function sqlfluffDialectForTool(tool?: string): string {
  return (tool && TOOL_DIALECTS[tool]) || 'duckdb'
}

/**
 * Picks the best SQLFluff dialect for a query: trusts the explicit warehouse tool first,
 * then inspects dialect-specific syntax (e.g. Snowflake `IFF`/`TO_CHAR` passed via `load_file(sql)`).
 */
export function sqlfluffDialectForSql(sql?: string, tool?: string): string {
  if (tool && TOOL_DIALECTS[tool])
    return TOOL_DIALECTS[tool]
  if (!sql)
    return 'duckdb'
  if (/\b(?:IFF|TO_CHAR|TO_TIMESTAMP_NTZ|NVL|TRY_TO_NUMBER|DATEADD|DATEDIFF)\s*\(/i.test(sql))
    return 'snowflake'
  if (/`[\w-]+\.[\w-]+\.[\w-]+`/.test(sql))
    return 'bigquery'
  return 'duckdb'
}

function normalizeDialect(dialect?: string): string {
  const clean = dialect?.trim().toLowerCase()
  return clean && ALLOWED_DIALECTS.has(clean) ? clean : 'duckdb'
}

/** Keywords in capitals, functions in lower case, tailored to the active SQL dialect. */
function configForDialect(dialect: string): string {
  return `[sqlfluff]
dialect = ${dialect}
max_line_length = 80

[sqlfluff:rules:capitalisation.keywords]
capitalisation_policy = upper

[sqlfluff:rules:capitalisation.functions]
extended_capitalisation_policy = lower
`
}
const RULES = 'layout,capitalisation'
const TIMEOUT_MS = 10_000
const MAX_CACHED = 500

interface Runner {
  command: string
  args: string[]
}

interface RunResult {
  code: number
  stdout: string
}

function runnersFor(setting: string | undefined): Runner[] {
  if (setting === 'off')
    return []
  if (setting)
    return [{ command: setting, args: [] }]
  const home = os.homedir()
  const extraBins = [
    path.join(home, '.local', 'bin', 'sqlfluff'),
    '/opt/homebrew/bin/sqlfluff',
    '/usr/local/bin/sqlfluff',
  ].filter(p => fs.existsSync(p))
  const extraUvx = [
    path.join(home, '.local', 'bin', 'uvx'),
    '/opt/homebrew/bin/uvx',
    '/usr/local/bin/uvx',
  ].filter(p => fs.existsSync(p))
  return [
    { command: 'sqlfluff', args: [] },
    ...extraBins.map(command => ({ command, args: [] })),
    { command: 'uvx', args: ['--offline', 'sqlfluff'] },
    ...extraUvx.map(command => ({ command, args: ['--offline', 'sqlfluff'] })),
  ]
}

function run(runner: Runner, args: string[], input: string): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(runner.command, [...runner.args, ...args], { stdio: ['pipe', 'pipe', 'ignore'], timeout: TIMEOUT_MS })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.on('error', () => resolve({ code: -1, stdout: '' }))
    child.on('close', code => resolve({ code: code ?? -1, stdout }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

function configFile(dialect: string): string {
  const safe = normalizeDialect(dialect)
  const content = configForDialect(safe)
  const file = path.join(os.tmpdir(), `tinypivot-sqlfluff-${safe}.cfg`)
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content)
    fs.writeFileSync(file, content)
  return file
}

/**
 * A formatter that finds SQLFluff once, formats one query at a time (each run takes about a
 * second), and remembers what it formatted. It resolves `null` when SQLFluff is missing or fails.
 */
export function sqlfluffFormatter(setting = process.env.TINYPIVOT_SQLFLUFF): SqlFormatter {
  let found: Promise<Runner | null> | undefined
  let queue: Promise<unknown> = Promise.resolve()
  const cache = new Map<string, string | null>()

  const sqlfluff = () => {
    found ??= (async () => {
      for (const runner of runnersFor(setting)) {
        const out = await run(runner, ['--version'], '')
        if (out.code === 0 && /sqlfluff/i.test(out.stdout))
          return runner
      }
      return null
    })()
    return found
  }

  const format = async (sql: string, dialect: string): Promise<string | null> => {
    const runner = await sqlfluff()
    if (!runner)
      return null
    const out = await run(runner, ['fix', '--config', configFile(dialect), '--rules', RULES, '--nocolor', '-q', '-'], sql)
    // 1 means some layout could not be fixed; what it printed is still the formatted query.
    const text = out.stdout.trim()
    return (out.code === 0 || out.code === 1) && text ? compactSqlInLists(text) : null
  }

  return (sql, dialect) => {
    const safeDialect = normalizeDialect(dialect)
    const cacheKey = `${safeDialect}\0${sql}`
    if (cache.has(cacheKey))
      return Promise.resolve(cache.get(cacheKey)!)
    const result = queue.then(() => format(sql, safeDialect))
    queue = result.catch(() => null)
    return result.then((text) => {
      if (cache.size >= MAX_CACHED)
        cache.delete(cache.keys().next().value!)
      cache.set(cacheKey, text)
      return text
    }, () => null)
  }
}
