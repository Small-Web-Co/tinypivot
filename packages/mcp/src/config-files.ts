import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'

/**
 * Readers for the config files database tools already keep on people's machines (gcloud, the
 * Snowflake CLI, the Databricks CLI, the MySQL client), so TinyPivot can reuse a sign-in someone
 * already has instead of asking for another one. Secrets are read where they live, never copied.
 */

export type IniFile = Record<string, Record<string, string>>

/** Parses an INI file: `[section]` headers, `key = value` lines, `;` and `#` comments. Keys before any section go under ''. */
export function parseIni(text: string): IniFile {
  const out: IniFile = {}
  let section = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith(';') || line.startsWith('#'))
      continue
    const header = line.match(/^\[(.+)\]$/)
    if (header) {
      section = header[1].trim()
      continue
    }
    const eq = line.indexOf('=')
    const key = (eq === -1 ? line : line.slice(0, eq)).trim()
    const value = eq === -1 ? '' : line.slice(eq + 1).trim().replace(/^(["'])(.*)\1$/, '$2')
    ;(out[section] ??= {})[key] = value
  }
  return out
}

/** The file's text, or undefined when it does not exist or cannot be read. */
export function readTextFile(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8')
  }
  catch {
    return undefined
  }
}

export function readIniFile(file: string): IniFile | undefined {
  const text = readTextFile(file)
  return text === undefined ? undefined : parseIni(text)
}

export function readTomlFile(file: string): Record<string, unknown> | undefined {
  const text = readTextFile(file)
  return text === undefined ? undefined : parseToml(text) as Record<string, unknown>
}

/** `~/…` expanded to the home folder. */
export function expandHome(file: string, home = os.homedir()): string {
  return file === '~' || file.startsWith('~/') ? path.join(home, file.slice(1)) : file
}

/** The first of `files` that exists. */
export function firstExisting(files: string[]): string | undefined {
  return files.find(file => fs.existsSync(file))
}

/* gcloud */

/** The project of gcloud's active configuration, when gcloud has application default credentials to use with it. */
export function detectGcloudProject(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string | undefined {
  const configDir = env.CLOUDSDK_CONFIG || path.join(home, '.config', 'gcloud')
  const credentials = env.GOOGLE_APPLICATION_CREDENTIALS || path.join(configDir, 'application_default_credentials.json')
  if (!fs.existsSync(credentials))
    return undefined
  if (env.GOOGLE_CLOUD_PROJECT)
    return env.GOOGLE_CLOUD_PROJECT
  const active = readTextFile(path.join(configDir, 'active_config'))?.trim() || 'default'
  return readIniFile(path.join(configDir, 'configurations', `config_${active}`))?.core?.project || undefined
}

/* Snowflake: the connections.toml shared by the Snowflake CLI, the Python connector and Snowflake's MCP server. */

export function snowflakeHomeDirs(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  return [
    ...(env.SNOWFLAKE_HOME ? [env.SNOWFLAKE_HOME] : []),
    path.join(home, '.snowflake'),
    ...(process.platform === 'darwin' ? [path.join(home, 'Library', 'Application Support', 'snowflake')] : []),
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'snowflake'),
  ]
}

export interface SnowflakeConnectionFile {
  file: string
  /** The connection to use when none is named: config.toml's default, else `default`. */
  defaultName: string
  connections: Record<string, Record<string, unknown>>
}

export function readSnowflakeConnections(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): SnowflakeConnectionFile | undefined {
  for (const dir of snowflakeHomeDirs(env, home)) {
    const file = path.join(dir, 'connections.toml')
    const connections = readTomlFile(file)
    if (!connections)
      continue
    const config = readTomlFile(path.join(dir, 'config.toml'))
    const fromConfig = typeof config?.default_connection_name === 'string' ? config.default_connection_name : undefined
    const defaultName = env.SNOWFLAKE_DEFAULT_CONNECTION_NAME || fromConfig || 'default'
    const tables = Object.fromEntries(Object.entries(connections).filter(([, v]) => typeof v === 'object' && v !== null)) as Record<string, Record<string, unknown>>
    return { file, defaultName, connections: tables }
  }
  return undefined
}

/* Databricks: the profiles the Databricks CLI and SDKs read. */

export function databricksConfigFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.DATABRICKS_CONFIG_FILE || path.join(home, '.databrickscfg')
}

/* ClickHouse: clickhouse-client's own config file. */

export function clickHouseClientConfigFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.CLICKHOUSE_CLIENT_CONFIG || path.join(home, '.clickhouse-client', 'config.xml')
}

/* MySQL: the client option file. */

export function mysqlOptionFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.MYSQL_OPTION_FILE || path.join(home, '.my.cnf')
}

/* dbt: ~/.dbt/profiles.yml (or DBT_PROFILES_DIR/profiles.yml or ./profiles.yml) for Snowflake targets. */

export function dbtProfilesFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const dir = env.DBT_PROFILES_DIR?.trim()
  return dir ? path.join(expandHome(dir, home), 'profiles.yml') : path.join(home, '.dbt', 'profiles.yml')
}

export interface SnowsqlConnection {
  file: string
  name: string
  settings: Record<string, string>
}

/** Reads `~/.snowsql/config` (`[connections]` and `[connections.<name>]` INI sections). */
export function readSnowsqlConnections(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): SnowsqlConnection[] {
  const file = env.SNOWSQL_CONFIG?.trim() ? expandHome(env.SNOWSQL_CONFIG.trim(), home) : path.join(home, '.snowsql', 'config')
  const ini = readIniFile(file)
  if (!ini)
    return []
  const base = ini.connections ?? {}
  const out: SnowsqlConnection[] = []
  const normalize = (raw: Record<string, string>): Record<string, string> => {
    const res: Record<string, string> = {}
    const map: Record<string, string> = {
      accountname: 'account',
      account: 'account',
      username: 'user',
      user: 'user',
      password: 'password',
      authenticator: 'authenticator',
      private_key_path: 'private_key_path',
      warehousename: 'warehouse',
      warehouse: 'warehouse',
      dbname: 'database',
      database: 'database',
      schemaname: 'schema',
      schema: 'schema',
      rolename: 'role',
      role: 'role',
    }
    for (const [k, v] of Object.entries(raw)) {
      const target = map[k.toLowerCase()]
      if (target && v.trim())
        res[target] = v.trim()
    }
    return res
  }

  for (const [section, values] of Object.entries(ini)) {
    if (section.startsWith('connections.')) {
      const name = section.slice('connections.'.length).trim()
      const merged = normalize({ ...base, ...values })
      if (name && merged.account && merged.user)
        out.push({ file, name, settings: merged })
    }
  }
  const baseNorm = normalize(base)
  if (baseNorm.account && baseNorm.user)
    out.unshift({ file, name: 'default', settings: baseNorm })
  return out
}

/** Saved TinyPivot warehouse pointers/configs created via in-session `connect_warehouse`. */
export function savedConnectionsFile(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const xdg = env.XDG_CONFIG_HOME?.trim() || path.join(home, '.config')
  return path.join(xdg, 'tinypivot', 'connections.json')
}

export interface SavedConnectionsStore {
  /** Keyed by warehouse id (`snowflake`, `postgres`, `bigquery`, `databricks`, `clickhouse`, `mysql`). */
  warehouses: Record<string, Record<string, string>>
}

export function readSavedConnections(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): SavedConnectionsStore {
  const text = readTextFile(savedConnectionsFile(env, home))
  if (!text)
    return { warehouses: {} }
  try {
    const parsed = JSON.parse(text) as Partial<SavedConnectionsStore>
    if (parsed && typeof parsed.warehouses === 'object' && parsed.warehouses !== null)
      return { warehouses: parsed.warehouses }
  }
  catch {
    // Ignore malformed saved file
  }
  return { warehouses: {} }
}

export function writeSavedConnection(
  warehouseId: string,
  envVars: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string {
  const file = savedConnectionsFile(env, home)
  const current = readSavedConnections(env, home)
  current.warehouses[warehouseId] = { ...envVars }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 })
  return file
}

export interface DbtSnowflakeProfile {
  file: string
  profile: string
  target: string
  settings: Record<string, string>
}

function resolveDbtValue(raw: string, env: NodeJS.ProcessEnv): string {
  const unquoted = raw.trim().replace(/^(["'])(.*)\1$/, '$2')
  return unquoted.replace(
    /\{\{\s*env_var\(\s*['"]([^'"]+)['"]\s*(?:,\s*['"]([^'"]*)['"]\s*)?\)\s*\}\}/g,
    (_, key: string, fallback?: string) => env[key] ?? fallback ?? '',
  ).trim()
}

/**
 * Reads Snowflake targets from dbt's `profiles.yml` without adding a YAML dependency.
 * Returns one entry per profile whose active (or first) Snowflake output has an account & user.
 */
export function readDbtSnowflakeProfiles(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): DbtSnowflakeProfile[] {
  const file = dbtProfilesFile(env, home)
  const text = readTextFile(file)
  if (!text)
    return []

  const profiles = new Map<string, { target?: string, outputs: Map<string, Record<string, string>> }>()
  let currentProfile: string | null = null
  let inOutputs = false
  let outputsIndent = -1
  let currentOutput: string | null = null
  let outputIndent = -1

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#'))
      continue
    const indent = rawLine.length - rawLine.trimStart().length
    const clean = trimmed.replace(/\s+#.*$/, '')
    const colon = clean.indexOf(':')
    if (colon <= 0)
      continue
    const key = clean.slice(0, colon).trim().replace(/^(["'])(.*)\1$/, '$2')
    const val = clean.slice(colon + 1).trim()

    if (indent === 0) {
      currentProfile = key
      inOutputs = false
      currentOutput = null
      outputsIndent = -1
      outputIndent = -1
      if (!profiles.has(key))
        profiles.set(key, { outputs: new Map() })
      continue
    }
    if (!currentProfile)
      continue
    const prof = profiles.get(currentProfile)!

    if (inOutputs && indent <= outputsIndent) {
      inOutputs = false
      currentOutput = null
    }
    if (!inOutputs) {
      if (key === 'target' && val) {
        prof.target = resolveDbtValue(val, env)
      }
      else if (key === 'outputs' && !val) {
        inOutputs = true
        outputsIndent = indent
        currentOutput = null
        outputIndent = -1
      }
      continue
    }

    if (currentOutput === null || indent <= outputIndent) {
      if (!val) {
        currentOutput = key
        outputIndent = indent
        if (!prof.outputs.has(key))
          prof.outputs.set(key, {})
      }
      continue
    }

    if (val) {
      const targetMap = prof.outputs.get(currentOutput)!
      targetMap[key.toLowerCase()] = resolveDbtValue(val, env)
    }
  }

  const out: DbtSnowflakeProfile[] = []
  for (const [profile, data] of profiles.entries()) {
    const preferred = data.target ? data.outputs.get(data.target) : undefined
    const entries: Array<[string, Record<string, string>]> = preferred && data.target
      ? [[data.target, preferred], ...[...data.outputs.entries()].filter(([k]) => k !== data.target)]
      : [...data.outputs.entries()]
    const match = entries.find(([, s]) => s.type?.toLowerCase() === 'snowflake' && s.account && s.user)
    if (match)
      out.push({ file, profile, target: match[0], settings: match[1] })
  }
  return out
}
