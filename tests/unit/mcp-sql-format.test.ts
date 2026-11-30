// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatSql, shownSql, sqlName } from '../../packages/mcp/app/sqlFormat'
import { starterSql } from '../../packages/mcp/app/SqlPane'
import { sqlfluffDialectForTool, sqlfluffFormatter } from '../../packages/mcp/src/sql-format'
import { DatasetStore } from '../../packages/mcp/src/store'
import { Studio } from '../../packages/mcp/src/studio'

/** A stand-in for SQLFluff: answers --version, and "formats" by upper-casing and counting its runs. */
function fakeSqlfluff(): { command: string, runs: () => number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-fake-fluff-'))
  const counter = path.join(dir, 'runs')
  const command = path.join(dir, 'sqlfluff')
  fs.writeFileSync(command, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "sqlfluff, version 9.9.9"; exit 0; fi
echo run >> "${counter}"
tr 'a-z' 'A-Z'
exit 1
`, { mode: 0o755 })
  return { command, runs: () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').split('\n').filter(Boolean).length : 0) }
}

describe('formatting SQL with SQLFluff', () => {
  it('formats with SQLFluff once per query, keeping what it printed even when some layout was left', async () => {
    const fluff = fakeSqlfluff()
    const format = sqlfluffFormatter(fluff.command)
    expect(await format('select 1')).toBe('SELECT 1')
    expect(await format('select 1')).toBe('SELECT 1')
    expect(fluff.runs()).toBe(1)
  })

  it('formats nothing when SQLFluff is missing or turned off', async () => {
    expect(await sqlfluffFormatter('off')('select 1')).toBeNull()
    expect(await sqlfluffFormatter(path.join(os.tmpdir(), 'no-such-sqlfluff'))('select 1')).toBeNull()
  })

  it('gives the Studio each step\'s SQL in SQLFluff\'s layout once it is ready, including inherited chart steps', async () => {
    const dialectsSeen: Array<string | undefined> = []
    const store = new DatasetStore()
    const studio = new Studio(store, {
      formatSql: async (sql, dialect) => {
        dialectsSeen.push(dialect)
        return sql.toUpperCase()
      },
    })
    const ds = store.register({
      id: 'lai_share',
      name: 'LAI Share',
      source: 'snowflake://query',
      rows: [{ m: '2026-01', share: 0.25 }],
      viewMode: 'grid',
    })
    const rawSql = 'select m, share from da_us_pharma.gtn_prod.gtn_brand_market_share'
    studio.recordDatasetStep(ds, { actor: 'agent', tool: 'query_snowflake', sql: rawSql })
    studio.recordDatasetStep(ds, { actor: 'agent', tool: 'configure_chart', why: 'Plot share over time' })

    expect(studio.snapshot().steps[0].formattedSql).toBeUndefined()
    await new Promise(resolve => setTimeout(resolve, 0))
    const snap = studio.snapshot()
    expect(snap.steps[0]).toMatchObject({ editableSql: rawSql, formattedSql: rawSql.toUpperCase() })
    expect(snap.steps[1]).toMatchObject({
      editableSql: rawSql,
      formattedSql: rawSql.toUpperCase(),
      sqlTool: 'query_snowflake',
    })
    expect(dialectsSeen).toEqual(['snowflake'])
    expect(sqlfluffDialectForTool('query_snowflake')).toBe('snowflake')
    expect(sqlfluffDialectForTool('query')).toBe('duckdb')
  })
})

describe('sQL in the browser', () => {
  it('shows SQLFluff\'s layout when the server sent one, and formats here otherwise', () => {
    expect(shownSql({ editableSql: 'select 1', formattedSql: 'SELECT\n    1' })).toBe('SELECT\n    1')
    expect(shownSql({ editableSql: 'select a from t' })).toBe(formatSql('select a from t'))
    expect(formatSql('select a from t')).toBe('SELECT\n  a\nFROM\n  t')
  })

  it('never adds LIMIT truncation to starter SQL', () => {
    const sql = starterSql([{ id: 'mrr_by_region', name: 'MRR', columns: ['region', 'mrr'] }], 'mrr_by_region')
    expect(sql).toBe('SELECT *\nFROM mrr_by_region')
    expect(sql.toUpperCase()).not.toContain('LIMIT')
  })

  it('quotes a table or column name only when SQL needs it', () => {
    expect(sqlName('mrr_by_region')).toBe('mrr_by_region')
    expect(sqlName('2026_mrr_by_region')).toBe('"2026_mrr_by_region"')
    expect(sqlName('Order "ID"')).toBe('"Order ""ID"""')
  })
})
