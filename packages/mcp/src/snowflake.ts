import type { RuntimePackage } from './runtime-package.js'
import type { WarehouseConnector, WarehouseQueryResult, WarehouseTableSchema } from './warehouse.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { formatBytes } from './bigquery.js'
import { expandHome, readDbtSnowflakeProfiles, readSnowflakeConnections, readSnowsqlConnections } from './config-files.js'
import { toPlainValue } from './duckdb.js'
import { loadRuntimePackage, runtimePackageDir } from './runtime-package.js'
import { listFromEnv, plainName, QueryRefused, readOnlyStatementError, sessionSurvives } from './warehouse.js'

/**
 * Read-only Snowflake, through Snowflake's official Node driver. Each query passes three checks
 * before it runs: a text check (one SELECT, no write words), then EXPLAIN, which compiles it without
 * running it or using the warehouse: its plan must hold only read operations on allowed tables,
 * within the scan limit. It then runs as a single statement with a timeout and a query tag. A role
 * with read-only grants is still the strongest guard, and the docs recommend one.
 */

export const SNOWFLAKE_RUNTIME: RuntimePackage = {
  name: 'snowflake-sdk',
  version: '3.4.1',
  cacheName: 'snowflake-sdk-3.4.1',
  purpose: 'Snowflake queries',
}

const GB = 1_000_000_000
const DEFAULT_MAX_GB = 50
const DEFAULT_MAX_ROWS = 50_000
const DEFAULT_TIMEOUT_S = 180
const CONNECT_TIMEOUT_MS = 15_000
const MAX_LISTED_TABLES = 200
const QUERY_TAG = 'tinypivot'

export type SnowflakeAuth
  = | { kind: 'keypair', pem?: string, path?: string, passphrase?: string }
    | { kind: 'token', token: string }
    | { kind: 'oauth', token: string }
    | { kind: 'password', password: string }
    | { kind: 'browser' }

export interface SnowflakeConfig {
  account: string
  username: string
  auth: SnowflakeAuth
  role?: string
  warehouse?: string
  database?: string
  schema?: string
  /** `db`, `db.schema` or `db.schema.table` entries; empty means whatever the role can read. */
  allowed?: string[]
  /** Maximum planned bytes to scan (0 = unlimited). */
  maxBytes: number
  maxRows: number
  /** Statement timeout in seconds (default 180). */
  timeoutS?: number
}

/** A PEM key from an env var (with literal \n sequences) or a file, decrypted to PKCS8 when it has a passphrase. */
export function readPrivateKey(options: { pem?: string, path?: string, passphrase?: string }): string {
  const raw = options.pem ? options.pem.replace(/\\n/g, '\n') : fs.readFileSync(options.path!, 'utf8')
  const key = crypto.createPrivateKey({ key: raw, format: 'pem', ...(options.passphrase ? { passphrase: options.passphrase } : {}) })
  return key.export({ format: 'pem', type: 'pkcs8' }).toString()
}

/** connections.toml keys, as the TINYPIVOT_SNOWFLAKE_* setting each one fills. */
const CONNECTION_KEYS: Record<string, string> = {
  account: 'ACCOUNT',
  user: 'USER',
  username: 'USER',
  password: 'PASSWORD',
  token: 'TOKEN',
  authenticator: 'AUTHENTICATOR',
  private_key_file: 'PRIVATE_KEY_PATH',
  private_key_path: 'PRIVATE_KEY_PATH',
  private_key_raw: 'PRIVATE_KEY',
  private_key_file_pwd: 'PRIVATE_KEY_PASSPHRASE',
  private_key_passphrase: 'PRIVATE_KEY_PASSPHRASE',
  role: 'ROLE',
  warehouse: 'WAREHOUSE',
  database: 'DATABASE',
  schema: 'SCHEMA',
}

/**
 * The settings of the connection named by TINYPIVOT_SNOWFLAKE_CONNECTION, read from the
 * connections.toml that the Snowflake CLI, Python connector and Snowflake's MCP server share, so an
 * existing sign-in works as is. Empty when no connection is named; TINYPIVOT_SNOWFLAKE_* still win.
 */
export function snowflakeConnectionSettings(env: NodeJS.ProcessEnv = process.env, home?: string): Record<string, string> {
  const wanted = env.TINYPIVOT_SNOWFLAKE_CONNECTION?.trim()
  if (wanted) {
    const file = readSnowflakeConnections(env, home)
    const name = wanted === 'default' && file ? file.defaultName : wanted
    const connection = file?.connections[name]
    if (!connection) {
      console.error(`[tinypivot-mcp] Snowflake connection "${name}" was not found${file ? ` in ${file.file}` : ' (no connections.toml)'}; query_snowflake is off.`)
      return {}
    }
    const settings: Record<string, string> = {}
    for (const [key, value] of Object.entries(connection)) {
      const target = CONNECTION_KEYS[key.toLowerCase()]
      if (target && (typeof value === 'string' || typeof value === 'number'))
        settings[`TINYPIVOT_SNOWFLAKE_${target}`] = target === 'PRIVATE_KEY_PATH' ? expandHome(String(value), home) : String(value)
    }
    return settings
  }

  const wantedDbt = env.TINYPIVOT_SNOWFLAKE_DBT_PROFILE?.trim()
  if (wantedDbt) {
    const profiles = readDbtSnowflakeProfiles(env, home)
    const match = wantedDbt === 'default' ? profiles[0] : profiles.find(p => p.profile === wantedDbt)
    if (!match) {
      console.error(`[tinypivot-mcp] dbt Snowflake profile "${wantedDbt}" was not found in profiles.yml; query_snowflake is off.`)
      return {}
    }
    const settings: Record<string, string> = {}
    for (const [key, value] of Object.entries(match.settings)) {
      const target = CONNECTION_KEYS[key.toLowerCase()]
      if (target && value)
        settings[`TINYPIVOT_SNOWFLAKE_${target}`] = target === 'PRIVATE_KEY_PATH' ? expandHome(value, home) : value
    }
    return settings
  }

  const wantedSnowsql = env.TINYPIVOT_SNOWFLAKE_SNOWSQL_CONNECTION?.trim()
  if (wantedSnowsql) {
    const snowsqlConns = readSnowsqlConnections(env, home)
    const match = wantedSnowsql === 'default' ? snowsqlConns[0] : snowsqlConns.find(c => c.name === wantedSnowsql)
    if (!match) {
      console.error(`[tinypivot-mcp] SnowSQL connection "${wantedSnowsql}" was not found in ~/.snowsql/config; query_snowflake is off.`)
      return {}
    }
    const settings: Record<string, string> = {}
    for (const [key, value] of Object.entries(match.settings)) {
      const target = CONNECTION_KEYS[key.toLowerCase()]
      if (target && value)
        settings[`TINYPIVOT_SNOWFLAKE_${target}`] = target === 'PRIVATE_KEY_PATH' ? expandHome(value, home) : value
    }
    return settings
  }

  // Fallback to standard unprefixed SNOWFLAKE_* env vars when present.
  const stdAccount = env.SNOWFLAKE_ACCOUNT?.trim()
    || env.SNOWFLAKE_HOST?.trim()?.replace(/^https?:\/\//i, '').replace(/\.snowflakecomputing\.com.*$/i, '')
  const stdUser = env.SNOWFLAKE_USER?.trim() || env.SNOWFLAKE_USERNAME?.trim()
  if (stdAccount && stdUser) {
    const mapped: Record<string, string> = {
      TINYPIVOT_SNOWFLAKE_ACCOUNT: stdAccount,
      TINYPIVOT_SNOWFLAKE_USER: stdUser,
    }
    const pairs: Array<[string, string]> = [
      ['SNOWFLAKE_PASSWORD', 'TINYPIVOT_SNOWFLAKE_PASSWORD'],
      ['SNOWFLAKE_TOKEN', 'TINYPIVOT_SNOWFLAKE_TOKEN'],
      ['SNOWFLAKE_AUTHENTICATOR', 'TINYPIVOT_SNOWFLAKE_AUTHENTICATOR'],
      ['SNOWFLAKE_PRIVATE_KEY', 'TINYPIVOT_SNOWFLAKE_PRIVATE_KEY'],
      ['SNOWFLAKE_PRIVATE_KEY_PATH', 'TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PATH'],
      ['SNOWFLAKE_PRIVATE_KEY_PASSPHRASE', 'TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PASSPHRASE'],
      ['SNOWFLAKE_ROLE', 'TINYPIVOT_SNOWFLAKE_ROLE'],
      ['SNOWFLAKE_WAREHOUSE', 'TINYPIVOT_SNOWFLAKE_WAREHOUSE'],
      ['SNOWFLAKE_DATABASE', 'TINYPIVOT_SNOWFLAKE_DATABASE'],
      ['SNOWFLAKE_SCHEMA', 'TINYPIVOT_SNOWFLAKE_SCHEMA'],
    ]
    for (const [src, dst] of pairs) {
      const v = env[src]?.trim()
      if (v)
        mapped[dst] = dst === 'TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PATH' ? expandHome(v, home) : v
    }
    return mapped
  }

  return {}
}

/** Snowflake settings from a named connection and TINYPIVOT_SNOWFLAKE_*, or undefined when no account is set. */
export function snowflakeConfigFromEnv(processEnv: NodeJS.ProcessEnv = process.env, home?: string): SnowflakeConfig | undefined {
  const env = { ...snowflakeConnectionSettings(processEnv, home), ...processEnv }
  const account = env.TINYPIVOT_SNOWFLAKE_ACCOUNT?.trim()
  const username = env.TINYPIVOT_SNOWFLAKE_USER?.trim()
  if (!account || !username)
    return undefined
  const rawMaxGb = env.TINYPIVOT_SNOWFLAKE_MAX_GB?.trim()
  const parsedMaxGb = rawMaxGb === undefined || rawMaxGb === '' ? Number.NaN : Number(rawMaxGb)
  const maxBytes = Number.isFinite(parsedMaxGb) && parsedMaxGb >= 0
    ? parsedMaxGb * GB
    : DEFAULT_MAX_GB * GB
  const parsedMaxRows = Number(env.TINYPIVOT_SNOWFLAKE_MAX_ROWS)
  const maxRows = Number.isFinite(parsedMaxRows) && parsedMaxRows > 0 ? Math.floor(parsedMaxRows) : DEFAULT_MAX_ROWS
  const parsedTimeoutS = Number(env.TINYPIVOT_SNOWFLAKE_TIMEOUT_S)
  const timeoutS = Number.isFinite(parsedTimeoutS) && parsedTimeoutS > 0 ? Math.floor(parsedTimeoutS) : DEFAULT_TIMEOUT_S
  return {
    account,
    username,
    auth: snowflakeAuthFromEnv(env),
    role: env.TINYPIVOT_SNOWFLAKE_ROLE?.trim() || undefined,
    warehouse: env.TINYPIVOT_SNOWFLAKE_WAREHOUSE?.trim() || undefined,
    database: env.TINYPIVOT_SNOWFLAKE_DATABASE?.trim() || undefined,
    schema: env.TINYPIVOT_SNOWFLAKE_SCHEMA?.trim() || undefined,
    allowed: listFromEnv(env.TINYPIVOT_SNOWFLAKE_ALLOWED),
    maxBytes,
    maxRows,
    timeoutS,
  }
}

/** An explicit authenticator first; else key pair, then a programmatic access token, then a password; browser sign-in when none is set. */
function snowflakeAuthFromEnv(env: NodeJS.ProcessEnv): SnowflakeAuth {
  const authenticator = env.TINYPIVOT_SNOWFLAKE_AUTHENTICATOR?.trim().toLowerCase()
  if (authenticator === 'externalbrowser')
    return { kind: 'browser' }
  if (authenticator === 'oauth' && env.TINYPIVOT_SNOWFLAKE_TOKEN)
    return { kind: 'oauth', token: env.TINYPIVOT_SNOWFLAKE_TOKEN }
  if (env.TINYPIVOT_SNOWFLAKE_PRIVATE_KEY || env.TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PATH) {
    // Read on first connect, so a bad key fails that query rather than the whole server.
    return {
      kind: 'keypair',
      pem: env.TINYPIVOT_SNOWFLAKE_PRIVATE_KEY,
      path: env.TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PATH,
      passphrase: env.TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PASSPHRASE,
    }
  }
  if (env.TINYPIVOT_SNOWFLAKE_TOKEN)
    return { kind: 'token', token: env.TINYPIVOT_SNOWFLAKE_TOKEN }
  if (env.TINYPIVOT_SNOWFLAKE_PASSWORD)
    return { kind: 'password', password: env.TINYPIVOT_SNOWFLAKE_PASSWORD }
  return { kind: 'browser' }
}

/** One open Snowflake session: runs a statement and returns up to `maxRows` rows plus the full count. */
export interface SnowflakeSessionLike {
  run: (sql: string, maxRows: number) => Promise<{ rows: Record<string, unknown>[], totalRows: number }>
  close: () => Promise<void>
}

export type SnowflakeSessionFactory = (config: SnowflakeConfig) => Promise<SnowflakeSessionLike>

interface PlanStats {
  operations: string[]
  tables: string[]
  bytes: number
}

/** Reads EXPLAIN USING JSON: every operation name, the tables scanned and the bytes they may read. */
export function parseExplain(content: string): PlanStats {
  const plan = JSON.parse(content) as { GlobalStats?: { bytesAssigned?: number }, Operations?: unknown }
  const ops = [plan.Operations].flat(3).filter((op): op is { operation?: string, objects?: string[] } => typeof op === 'object' && op !== null)
  return {
    operations: ops.flatMap(op => (op.operation ? [op.operation] : [])),
    tables: ops.flatMap(op => op.objects ?? []),
    bytes: Number(plan.GlobalStats?.bytesAssigned ?? 0),
  }
}

const unquote = (name: string) => name.replace(/"/g, '').toLowerCase()

/** Whether a scanned object (`DB.SCHEMA.TABLE`) is covered by the allowlist. */
export function isAllowedObject(object: string, allowed: string[] | undefined): boolean {
  if (!allowed || allowed.length === 0)
    return true
  const parts = unquote(object).split('.')
  return allowed.some((entry) => {
    const want = unquote(entry).split('.')
    return want.every((part, i) => parts[i] === part)
  })
}

const WRITE_OPERATION = /insert|update|delete|merge|create|drop|alter|copy|unload|truncate/i

/** Checks EXPLAIN's verdict: read operations only, on allowed tables, under the scan cap. */
export function checkPlan(stats: PlanStats, config: Pick<SnowflakeConfig, 'allowed' | 'maxBytes'>): void {
  const write = stats.operations.find(op => WRITE_OPERATION.test(op))
  if (write)
    throw new QueryRefused(`Snowflake's plan includes a ${write} step; only reads can run here.`)
  const blocked = stats.tables.find(t => !isAllowedObject(t, config.allowed))
  if (blocked)
    throw new QueryRefused(`Table \`${blocked}\` is not in TINYPIVOT_SNOWFLAKE_ALLOWED.`)
  if (config.maxBytes > 0 && stats.bytes > config.maxBytes)
    throw new QueryRefused(`This query may scan ${formatBytes(stats.bytes)}, over the ${formatBytes(config.maxBytes)} limit (TINYPIVOT_SNOWFLAKE_MAX_GB; set 0 to disable). Filter on a clustered or date column, or select fewer columns.`)
}

/* The official driver, wrapped as a SnowflakeSessionLike. */

interface SdkStatement { getNumRows: () => number, streamRows: (o: { start: number, end: number }) => NodeJS.ReadableStream }
interface SdkConnection {
  connect: (cb: (err: Error | undefined) => void) => void
  connectAsync: (cb: (err: Error | undefined) => void) => Promise<void>
  execute: (o: { sqlText: string, streamResult?: boolean, parameters?: Record<string, unknown>, complete: (err: Error | undefined, stmt: SdkStatement) => void }) => void
  destroy: (cb: (err: Error | undefined) => void) => void
}
interface SdkModule {
  configure: (o: Record<string, unknown>) => void
  createConnection: (o: Record<string, unknown>) => SdkConnection
}

function authOptions(auth: SnowflakeAuth): Record<string, unknown> {
  switch (auth.kind) {
    case 'keypair': return { authenticator: 'SNOWFLAKE_JWT', privateKey: readPrivateKey(auth) }
    case 'token': return { authenticator: 'PROGRAMMATIC_ACCESS_TOKEN', token: auth.token }
    case 'oauth': return { authenticator: 'OAUTH', token: auth.token }
    case 'password': return { authenticator: 'SNOWFLAKE', password: auth.password }
    case 'browser': return { authenticator: 'EXTERNALBROWSER' }
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

function execute(connection: SdkConnection, sqlText: string): Promise<SdkStatement> {
  return new Promise((resolve, reject) => {
    connection.execute({
      sqlText,
      streamResult: true,
      parameters: { MULTI_STATEMENT_COUNT: 1 },
      complete: (err, stmt) => (err ? reject(err) : resolve(stmt)),
    })
  })
}

function readRows(stmt: SdkStatement, count: number): Promise<Record<string, unknown>[]> {
  if (count === 0)
    return Promise.resolve([])
  return new Promise((resolve, reject) => {
    const rows: Record<string, unknown>[] = []
    stmt.streamRows({ start: 0, end: count - 1 })
      .on('data', (row: Record<string, unknown>) => rows.push(row))
      .on('error', reject)
      .on('end', () => resolve(rows))
  })
}

/** Options for the official driver's connection. */
export function snowflakeConnectionOptions(config: SnowflakeConfig): Record<string, unknown> {
  return {
    account: config.account,
    username: config.username,
    ...authOptions(config.auth),
    ...(config.role ? { role: config.role } : {}),
    ...(config.warehouse ? { warehouse: config.warehouse } : {}),
    ...(config.database ? { database: config.database } : {}),
    ...(config.schema ? { schema: config.schema } : {}),
    application: 'TinyPivot',
    queryTag: QUERY_TAG,
    clientSessionKeepAlive: true,
    // Integers arrive as BigInt, so ids and counts past 2^53 stay exact (as text) instead of rounding.
    jsTreatIntegerAsBigInt: true,
  }
}

const officialSession: SnowflakeSessionFactory = async (config) => {
  const sdk = await loadRuntimePackage<SdkModule>(SNOWFLAKE_RUNTIME)
  // The MCP server talks over stdout, so the driver must never log to the console.
  const logDir = runtimePackageDir(SNOWFLAKE_RUNTIME)
  fs.mkdirSync(logDir, { recursive: true })
  sdk.configure({ logLevel: 'ERROR', logFilePath: path.join(logDir, 'snowflake.log'), additionalLogToConsole: false })

  const connection = sdk.createConnection(snowflakeConnectionOptions(config))
  // Browser sign-in needs connectAsync; the other methods use connect.
  const connected = config.auth.kind === 'browser'
    ? connection.connectAsync(() => {})
    : new Promise<void>((resolve, reject) => connection.connect(err => (err ? reject(err) : resolve())))
  const timeoutMs = config.auth.kind === 'browser' ? 120_000 : CONNECT_TIMEOUT_MS
  try {
    await withTimeout(connected, timeoutMs, `Could not connect to Snowflake within ${timeoutMs / 1000}s.`)
    await execute(connection, `ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = ${config.timeoutS ?? DEFAULT_TIMEOUT_S}`)
  }
  catch (error) {
    connection.destroy(() => {})
    throw error
  }

  return {
    run: async (sql, maxRows) => {
      const stmt = await execute(connection, sql)
      const totalRows = stmt.getNumRows()
      return { rows: await readRows(stmt, Math.min(totalRows, maxRows)), totalRows }
    },
    close: () => new Promise(resolve => connection.destroy(() => resolve())),
  }
}

async function listTables(session: SnowflakeSessionLike, config: SnowflakeConfig): Promise<string[]> {
  const fullNames = config.allowed?.filter(entry => entry.split('.').length === 3)
  if (fullNames?.length)
    return fullNames
  if (!config.database)
    return []
  const db = `"${config.database.replace(/"/g, '""')}"`
  const schemaFilter = config.schema ? ` AND table_schema = '${config.schema.replace(/'/g, '\'\'').toUpperCase()}'` : ''
  const { rows } = await session.run(
    `SELECT table_catalog || '.' || table_schema || '.' || table_name AS name FROM ${db}.information_schema.tables WHERE table_schema <> 'INFORMATION_SCHEMA'${schemaFilter} ORDER BY 1 LIMIT ${MAX_LISTED_TABLES}`,
    MAX_LISTED_TABLES,
  )
  return rows.map(row => String(row.NAME ?? row.name)).filter(name => isAllowedObject(name, config.allowed))
}

async function runQuery(session: SnowflakeSessionLike, config: SnowflakeConfig, sql: string): Promise<WarehouseQueryResult> {
  const cleaned = sql.trim().replace(/;+\s*$/, '')
  const textError = readOnlyStatementError(cleaned)
  if (textError)
    throw new QueryRefused(textError)
  const explained = await session.run(`EXPLAIN USING JSON ${cleaned}`, 1)
  const content = explained.rows[0]?.content ?? explained.rows[0]?.CONTENT
  if (typeof content !== 'string')
    throw new QueryRefused('Snowflake did not return a plan for this query, so it was not run.')
  const stats = parseExplain(content)
  checkPlan(stats, config)

  const { rows, totalRows } = await session.run(cleaned, config.maxRows)
  return {
    rows: rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, toSnowflakePlainValue(value)]))),
    truncated: totalRows > config.maxRows,
    note: `Snowflake planned to scan up to ${formatBytes(stats.bytes)} (limit ${formatBytes(config.maxBytes)}).`,
  }
}

/**
 * A row value as plain JSON. With `jsTreatIntegerAsBigInt` the driver returns integers as
 * big-integer objects (they have `toJSNumber`): safe ones become numbers, larger ones exact text.
 */
export function toSnowflakePlainValue(value: unknown): unknown {
  const isBigInteger = typeof value === 'object' && value !== null && typeof (value as { toJSNumber?: unknown }).toJSNumber === 'function'
  return toPlainValue(isBigInteger ? BigInt(String(value)) : value)
}

async function describeSnowflakeTables(session: SnowflakeSessionLike, config: SnowflakeConfig, requested?: string[]): Promise<WarehouseTableSchema[]> {
  if (!config.database)
    return []
  const db = `"${config.database.replace(/"/g, '""')}"`
  const schemaFilter = config.schema ? ` AND table_schema = '${config.schema.replace(/'/g, '\'\'').toUpperCase()}'` : ''
  const { rows } = await session.run(
    `SELECT table_catalog || '.' || table_schema || '.' || table_name AS tbl, column_name AS col, data_type AS dtype
     FROM ${db}.information_schema.columns WHERE table_schema <> 'INFORMATION_SCHEMA'${schemaFilter}
     ORDER BY 1, ordinal_position LIMIT 1000`,
    1000,
  )
  const filters = requested?.map(t => t.replace(/"/g, '').toLowerCase())
  const byTable = new Map<string, WarehouseTableSchema>()
  for (const row of rows) {
    const tbl = String(row.TBL ?? row.tbl ?? '')
    if (!tbl || !isAllowedObject(tbl, config.allowed))
      continue
    if (filters?.length && !filters.some(f => tbl.toLowerCase() === f || tbl.toLowerCase().endsWith(`.${f}`) || tbl.toLowerCase().startsWith(`${f}.`)))
      continue
    const entry = byTable.get(tbl) ?? { name: tbl, columns: [] }
    entry.columns.push({ name: String(row.COL ?? row.col ?? ''), type: String(row.DTYPE ?? row.dtype ?? '') })
    byTable.set(tbl, entry)
  }
  return [...byTable.values()].slice(0, 20)
}

export function snowflakeConnector(config: SnowflakeConfig, createSession: SnowflakeSessionFactory = officialSession): WarehouseConnector {
  let session: Promise<SnowflakeSessionLike> | undefined
  const getSession = () => {
    session ??= createSession(config)
    session.catch(() => {
      session = undefined
    })
    return session
  }
  /** A session that hit an error is closed and replaced on the next call, never reused. */
  const withSession = async <T>(work: (s: SnowflakeSessionLike) => Promise<T>): Promise<T> => {
    const current = await getSession()
    try {
      return await work(current)
    }
    catch (error) {
      // A refusal or a SQL error leaves the session healthy (keeping a browser sign-in); anything else may have broken it.
      if (!sessionSurvives(error)) {
        session = undefined
        await current.close().catch(() => {})
      }
      throw error
    }
  }
  const where = [config.database, config.schema].filter(Boolean).join('.')
  return {
    id: 'snowflake',
    label: 'Snowflake',
    toolName: 'query_snowflake',
    sqlHint: `Snowflake SQL (SELECT/WITH, sql or queries[])${where ? `; unqualified tables resolve in ${where}` : '; name tables database.schema.table'}.`,
    freeAlternative: 'export with `snowsql -o output_format=csv` and pass the file to `load_file`',
    maxRows: config.maxRows,
    dialect: {
      quoteName: plainName,
      median: expr => `MEDIAN(${expr})`,
      approxCountDistinct: expr => `APPROX_COUNT_DISTINCT(${expr})`,
      sampleDistinct: (expr, limit) => `ARRAY_TO_STRING(ARRAY_SLICE(ARRAY_AGG(DISTINCT TO_VARCHAR(${expr})), 0, ${limit}), ', ')`,
      yearMonth: expr => `TO_CHAR(CAST(${expr} AS DATE), 'YYYY-MM')`,
    },
    listTables: () => withSession(s => listTables(s, config)),
    describeTables: tables => withSession(s => describeSnowflakeTables(s, config, tables)),
    query: sql => withSession(s => runQuery(s, config, sql)),
  }
}
