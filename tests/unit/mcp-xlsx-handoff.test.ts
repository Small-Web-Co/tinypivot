import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HistoryStore } from '../../packages/mcp/src/history'
import { profileDirectory } from '../../packages/mcp/src/profile'
import { createTinyPivotMcpServer } from '../../packages/mcp/src/server'
import { DatasetStore, readXlsxFile } from '../../packages/mcp/src/store'
import { Studio } from '../../packages/mcp/src/studio'

const mcpRequire = createRequire(path.resolve(process.cwd(), 'packages/mcp/package.json'))
const ExcelJS = mcpRequire('exceljs') as typeof import('exceljs')

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  return ((result.content as Array<{ text?: string }>) ?? []).map(c => c.text ?? '').join('\n')
}

async function createMultiSheetWorkbook(filePath: string): Promise<void> {
  const wb = new ExcelJS.Workbook()
  const readme = wb.addWorksheet('README')
  readme.addRow(['Sheet', 'Description'])
  readme.addRow(['A-MSI', 'MSI status'])
  readme.addRow(['D-SE-acetyl', 'Significant genes by acetylproteomics'])
  readme.addRow(['F-SS-phospho', 'Phospho FDR by gene'])

  for (const name of ['A-MSI', 'B-SE-proteomics', 'C-SE-phospho']) {
    const ws = wb.addWorksheet(name)
    ws.addRow(['idx', 'score'])
    ws.addRow(['S001', 1.2])
  }

  // Sheet 5: headerless 1-column gene list (16 rows, no header)
  const acetyl = wb.addWorksheet('D-SE-acetyl')
  for (let i = 1; i <= 16; i++)
    acetyl.addRow([`GENE${i}`])

  // Sheet 6
  const mut = wb.addWorksheet('E-Mutation-adjacent')
  mut.addRow(['Sample', 'CHROM'])
  mut.addRow(['C3L-00006', 'chr9'])

  // Sheet 7: target sheet previously truncated by 4-sheet / 6-name cap
  const phospho = wb.addWorksheet('F-SS-phospho')
  phospho.addRow(['Gene', 'FDR'])
  phospho.addRow(['CBX3', 0.01])
  phospho.addRow(['ABCF1', 0.05])

  await wb.xlsx.writeFile(filePath)
}

describe('multi-sheet .xlsx discovery, headerless lists & Parquet handoff', () => {
  let tmpDir: string

  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('TINYPIVOT_NO_STUDIO', '1')
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-xlsx-handoff-'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('profileDirectory surfaces all 7+ sheets, README descriptions, and headerless 1-col sheets', async () => {
    const xlsxPath = path.join(tmpDir, 'proteomics.xlsx')
    await createMultiSheetWorkbook(xlsxPath)

    const out = await profileDirectory(tmpDir, { isPro: true })
    expect(out).toContain('7 sheets')
    expect(out).toContain('D-SE-acetyl')
    expect(out).toContain('F-SS-phospho')
    expect(out).toContain('README:')
    expect(out).toContain('Significant genes by acetylproteomics')
    expect(out).toContain('16r, headerless -> col `value`')
  })

  it('streams large .xlsx files sheet-by-sheet without loading other sheets into DOM', async () => {
    const xlsxPath = path.join(tmpDir, 'proteomics.xlsx')
    await createMultiSheetWorkbook(xlsxPath)

    // Force streaming path via streamThresholdBytes: 0
    const acetyl = await readXlsxFile(xlsxPath, 'D-SE-acetyl', { streamThresholdBytes: 0 })
    expect(acetyl.sheetName).toBe('D-SE-acetyl')
    expect(acetyl.sheetNames).toHaveLength(7)
    expect(acetyl.headerless).toBe(true)
    expect(acetyl.rows).toHaveLength(16)
    expect(acetyl.rows[0].value).toBe('GENE1')

    const phospho = await readXlsxFile(xlsxPath, 'F-SS-phospho', { streamThresholdBytes: 0 })
    expect(phospho.sheetName).toBe('F-SS-phospho')
    expect(phospho.headerless).toBeUndefined()
    expect(phospho.rows).toEqual([
      { Gene: 'CBX3', FDR: 0.01 },
      { Gene: 'ABCF1', FDR: 0.05 },
    ])

    await expect(readXlsxFile(xlsxPath, 'MissingSheet', { streamThresholdBytes: 0 })).rejects.toThrow(/Sheet "MissingSheet" not found.*F-SS-phospho/)
  })

  it('load_file preserves all 16 headerless rows, materializes Parquet handoff, and exposes it in list_datasets', async () => {
    const xlsxPath = path.join(tmpDir, 'proteomics.xlsx')
    await createMultiSheetWorkbook(xlsxPath)

    const historyDir = path.join(tmpDir, 'history')
    const store = new DatasetStore()
    const history = new HistoryStore({ dir: historyDir, enabled: true })
    const studio = new Studio(store, { history })
    const { server } = createTinyPivotMcpServer({ store, studio, reprintCards: false })

    const [ct, st] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    await Promise.all([server.connect(st), client.connect(ct)])

    try {
      const loadRes = await client.callTool({
        name: 'load_file',
        arguments: { filePath: xlsxPath, sheet: 'D-SE-acetyl' },
      })
      const loadText = textOf(loadRes)
      expect(loadText).toContain('Headerless 1-column sheet detected: all 16 rows kept under column `value`')
      expect(loadText).toContain('Handoff file (DuckDB/Python):')

      const match = /Handoff file \(DuckDB\/Python\): `([^`]+)`/.exec(loadText)
      expect(match?.[1]).toBeTruthy()
      const handoffFile = match![1]
      expect(handoffFile.endsWith('.parquet')).toBe(true)
      expect(fs.existsSync(handoffFile)).toBe(true)

      // Verify DuckDB reads back all 16 rows cleanly from the materialized Parquet file
      const qRes = await client.callTool({
        name: 'query',
        arguments: {
          sql: `SELECT COUNT(*) AS n, MIN(value) AS first_gene FROM read_parquet('${handoffFile.replace(/'/g, '\'\'')}')`,
          saveParquet: true,
        },
      })
      const qText = textOf(qRes)
      expect(qText).toContain('16')
      expect(qText).toContain('GENE1')
      expect(qText).toContain('Handoff file (DuckDB/Python):')

      // Verify list_datasets includes the handoff file path
      const listRes = await client.callTool({ name: 'list_datasets', arguments: {} })
      expect(textOf(listRes)).toContain(handoffFile)

      // Verify HistoryStore.prune removes .parquet files along with .jsonl.gz
      const pruned = history.prune(new Date(Date.now() + 45 * 24 * 60 * 60 * 1000))
      expect(pruned).toBeGreaterThanOrEqual(2)
      expect(fs.existsSync(handoffFile)).toBe(false)
    }
    finally {
      await client.close()
    }
  })
})
