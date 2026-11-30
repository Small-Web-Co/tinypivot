import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseIni, writeSavedConnection } from '../../packages/mcp/src/config-files'
import { runInitCommand } from '../../packages/mcp/src/init'
import { autoDetectWarehouses, buildWarehouseEnvFromConfig } from '../../packages/mcp/src/server'
import { snowflakeConfigFromEnv } from '../../packages/mcp/src/snowflake'
import { detectWarehouses } from '../../packages/mcp/src/warehouse-detect'

describe('finding warehouse sign-ins a person already has', () => {
  let home: string

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-detect-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'))
    for (const name of ['CLICKHOUSE_CLIENT_CONFIG', 'MYSQL_OPTION_FILE', 'CLOUDSDK_CONFIG', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'SNOWFLAKE_HOME', 'SNOWFLAKE_DEFAULT_CONNECTION_NAME', 'SNOWFLAKE_ACCOUNT', 'SNOWFLAKE_USER', 'DBT_PROFILES_DIR', 'DATABRICKS_CONFIG_FILE', 'DATABRICKS_HOST', 'DATABRICKS_TOKEN'])
      vi.stubEnv(name, '')
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await fs.rm(home, { recursive: true, force: true })
  })

  async function write(rel: string, text: string) {
    const file = path.join(home, rel)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, text)
  }

  async function signInEverywhere() {
    await write('.config/gcloud/application_default_credentials.json', '{"type":"authorized_user"}')
    await write('.config/gcloud/active_config', 'work\n')
    await write('.config/gcloud/configurations/config_work', '[core]\nproject = acme-analytics\naccount = analyst@example.com\n')
    await write('.snowflake/connections.toml', '[default]\naccount = "acme-xy12345"\nuser = "ANALYST"\n')
    await write('.databrickscfg', '[DEFAULT]\nhost = https://acme.cloud.databricks.com\ntoken = dapi-test\n')
    await write('.clickhouse-client/config.xml', '<config><host>ch.acme.internal</host><password>ch-secret</password></config>')
    await write('.my.cnf', '[client]\nuser = reader\npassword = my-secret\n[mysql]\ndatabase = acme\n')
  }

  it('finds gcloud, Snowflake CLI and Databricks CLI sign-ins, pointing at them without secrets', async () => {
    await signInEverywhere()
    const found = detectWarehouses(process.env, home)
    expect(found.map(w => [w.id, w.env])).toEqual([
      ['bigquery', { TINYPIVOT_BIGQUERY_PROJECT: 'acme-analytics' }],
      ['snowflake', { TINYPIVOT_SNOWFLAKE_CONNECTION: 'default' }],
      ['databricks', { TINYPIVOT_DATABRICKS_PROFILE: 'DEFAULT' }],
      ['clickhouse', { TINYPIVOT_CLICKHOUSE_USE_CLIENT_CONFIG: '1' }],
      ['mysql', { TINYPIVOT_MYSQL_DATABASE: 'acme' }],
    ])
    for (const secret of ['dapi-test', 'ch-secret', 'my-secret'])
      expect(JSON.stringify(found)).not.toContain(secret)
  })

  it('finds nothing on a machine with no sign-ins, and ignores a gcloud project without credentials', async () => {
    expect(detectWarehouses(process.env, home)).toEqual([])
    await write('.config/gcloud/configurations/config_default', '[core]\nproject = acme\n')
    expect(detectWarehouses(process.env, home)).toEqual([])
  })

  it('init only reports what it found until --connect is passed', async () => {
    await signInEverywhere()
    await runInitCommand(['--targets=cursor', '--no-rules'])
    const cursor = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    expect(cursor.mcpServers.tinypivot.env).toBeUndefined()
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('init --connect=bigquery,snowflake,databricks,clickhouse,mysql')
  })

  it('init --connect writes only the chosen pointers', async () => {
    await signInEverywhere()
    const summary = await runInitCommand(['--targets=cursor', '--no-rules', '--connect=bigquery,snowflake', '--json'])
    const cursor = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    expect(cursor.mcpServers.tinypivot.env).toEqual({ TINYPIVOT_BIGQUERY_PROJECT: 'acme-analytics', TINYPIVOT_SNOWFLAKE_CONNECTION: 'default' })
    expect(summary?.warehouses?.connected).toEqual(['bigquery', 'snowflake'])
  })

  it('init rejects an unknown warehouse', async () => {
    const summary = await runInitCommand(['--connect=oracle', '--json'])
    expect(summary).toMatchObject({ ok: false, error: 'Unknown warehouse(s): oracle.' })
  })

  it('parses INI files with comments, quotes and keys before any section', () => {
    expect(parseIni('top = 1\n; note\n[client]\nuser = "reader"\n# x\npassword=secret\n')).toEqual({ '': { top: '1' }, 'client': { user: 'reader', password: 'secret' } })
  })

  it('autoDetectWarehouses connects detected local logins automatically, supports dbt profiles.yml & SNOWFLAKE_* env vars, and honors opt-out', async () => {
    await signInEverywhere()
    const auto = autoDetectWarehouses({}, { home, silent: true })
    expect(auto.map(w => w.id)).toEqual(['bigquery', 'snowflake', 'databricks', 'clickhouse', 'mysql'])

    // Opt-out disables auto-detection cleanly
    expect(autoDetectWarehouses({ TINYPIVOT_AUTO_DETECT_WAREHOUSES: '0' }, { home, silent: true })).toEqual([])

    // Per-warehouse disable list works cleanly
    const filtered = autoDetectWarehouses({ TINYPIVOT_DISABLE_WAREHOUSES: 'mysql,clickhouse' }, { home, silent: true })
    expect(filtered.map(w => w.id)).toEqual(['bigquery', 'snowflake', 'databricks'])

    // Fresh home with only dbt profiles.yml (using env_var) auto-connects Snowflake
    const dbtHome = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-dbt-'))
    try {
      await fs.mkdir(path.join(dbtHome, '.dbt'), { recursive: true })
      await fs.writeFile(
        path.join(dbtHome, '.dbt', 'profiles.yml'),
        `pharma_gtn:\n  target: prod\n  outputs:\n    prod:\n      type: snowflake\n      account: xy99999.us-east-1\n      user: "{{ env_var('DBT_SF_USER', 'ANALYST') }}"\n      authenticator: externalbrowser\n      warehouse: ANALYTICS_WH\n`,
      )
      const fromDbt = autoDetectWarehouses({ DBT_SF_USER: 'BRICE' }, { home: dbtHome, silent: true })
      expect(fromDbt.map(w => w.toolName)).toEqual(['query_snowflake'])

      // Standard unprefixed SNOWFLAKE_ACCOUNT + SNOWFLAKE_USER also auto-connects
      const emptyHome = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-empty-'))
      try {
        const fromStdEnv = autoDetectWarehouses({ SNOWFLAKE_ACCOUNT: 'acme-1', SNOWFLAKE_USER: 'ANALYST' }, { home: emptyHome, silent: true })
        expect(fromStdEnv.map(w => w.toolName)).toEqual(['query_snowflake'])
      }
      finally {
        await fs.rm(emptyHome, { recursive: true, force: true })
      }
    }
    finally {
      await fs.rm(dbtHome, { recursive: true, force: true })
    }
  })

  it('auto-detects SnowSQL config, libpq PGHOST+PGDATABASE, saved connections.json, and configurable Snowflake limits', async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-snowsql-'))
    try {
      await fs.mkdir(path.join(tmpHome, '.snowsql'), { recursive: true })
      await fs.writeFile(
        path.join(tmpHome, '.snowsql', 'config'),
        '[connections]\naccountname = myorg-acct\nusername = BRICE\nauthenticator = externalbrowser\nwarehousename = ANALYTICS_WH\n',
      )
      // SnowSQL + libpq PGHOST/PGDATABASE connect Snowflake AND Postgres simultaneously!
      const both = autoDetectWarehouses(
        { PGHOST: 'localhost', PGDATABASE: 'analytics', PGUSER: 'readonly' },
        { home: tmpHome, silent: true },
      )
      expect(both.map(w => w.id).sort()).toEqual(['postgres', 'snowflake'])

      // Saved connection persists across restarts via ~/.config/tinypivot/connections.json
      const savedHome = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-saved-'))
      try {
        const mapped = buildWarehouseEnvFromConfig('snowflake', {
          account: 'saved-org',
          user: 'ANALYST',
          authenticator: 'externalbrowser',
          maxRows: '100000',
          timeoutS: '300',
          maxGb: '0',
        })
        writeSavedConnection('snowflake', mapped, { XDG_CONFIG_HOME: path.join(savedHome, '.config') }, savedHome)
        const restored = autoDetectWarehouses({ XDG_CONFIG_HOME: path.join(savedHome, '.config') }, { home: savedHome, silent: true })
        expect(restored.map(w => w.id)).toEqual(['snowflake'])
        const cfg = snowflakeConfigFromEnv(mapped, savedHome)
        expect(cfg).toMatchObject({ maxRows: 100_000, timeoutS: 300, maxBytes: 0 })
        // Default limits raised to 50,000 rows & 180s timeout
        const defaults = snowflakeConfigFromEnv({ TINYPIVOT_SNOWFLAKE_ACCOUNT: 'a', TINYPIVOT_SNOWFLAKE_USER: 'u' }, savedHome)
        expect(defaults).toMatchObject({ maxRows: 50_000, timeoutS: 180 })
      }
      finally {
        await fs.rm(savedHome, { recursive: true, force: true })
      }
    }
    finally {
      await fs.rm(tmpHome, { recursive: true, force: true })
    }
  })
})
