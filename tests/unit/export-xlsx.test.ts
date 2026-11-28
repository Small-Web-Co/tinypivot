import type { PivotExportData } from '../../packages/core/src/export'
import { createRequire } from 'node:module'
import path from 'node:path'
/**
 * Unit tests for XLSX export functions
 * Uses buildGridWorkbook / buildPivotWorkbook directly to avoid triggering downloads.
 */
import { describe, expect, it } from 'vitest'
import { buildGridWorkbook, buildPivotWorkbook, inspectXlsxBuffer, readXlsxBuffer, resolveExcelJS } from '../../packages/core/src/export/xlsx'
import { canUseXlsxExport, getFreeLicenseInfo } from '../../packages/core/src/license'

const coreRequire = createRequire(path.resolve(process.cwd(), 'packages/core/package.json'))
const ExcelJS = coreRequire('exceljs') as typeof import('exceljs')

// ---------------------------------------------------------------------------
// exceljs interop resolution (browser vs Node module shapes)
// ---------------------------------------------------------------------------

describe('resolveExcelJS (bundler interop shapes)', () => {
  const fakeExcelJS = { Workbook: class {} }

  it('resolves when Workbook is on the namespace itself', () => {
    expect(resolveExcelJS(fakeExcelJS)).toBe(fakeExcelJS)
  })

  it('resolves when wrapped one level under .default (Node CJS interop)', () => {
    expect(resolveExcelJS({ default: fakeExcelJS })).toBe(fakeExcelJS)
  })

  it('resolves when wrapped two levels under .default.default (browser bundler interop)', () => {
    expect(resolveExcelJS({ default: { default: fakeExcelJS } })).toBe(fakeExcelJS)
  })

  it('returns undefined when no candidate exposes a Workbook constructor', () => {
    expect(resolveExcelJS({ default: { notExcel: true } })).toBeUndefined()
    expect(resolveExcelJS(undefined)).toBeUndefined()
    expect(resolveExcelJS({ Workbook: 'not-a-function' })).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Sample data
// ---------------------------------------------------------------------------

const sampleData = [
  { name: 'Alice', age: 30, city: 'New York' },
  { name: 'Bob', age: 25, city: 'London' },
  { name: 'Charlie', age: 35, city: 'Paris' },
]
const sampleColumns = ['name', 'age', 'city']

describe('buildGridWorkbook with BigInt values (DuckDB/SQL sources)', () => {
  // exceljs JSON-stringifies cell values internally and throws on BigInt;
  // writeBuffer is where it surfaces. These rows must export without throwing.
  const bigIntData = [
    { name: 'Alice', total: 1234567890123n, qty: 5n },
    { name: 'Bob', total: 9007199254740993n, qty: 0n }, // > MAX_SAFE_INTEGER -> string
  ]

  it('exports BigInt cells without throwing and writes a valid buffer', async () => {
    const wb = await buildGridWorkbook(bigIntData, ['name', 'total', 'qty'])
    const buffer = await wb.xlsx.writeBuffer()
    expect(buffer.byteLength).toBeGreaterThan(0)
  })

  it('coerces safe BigInts to numbers and oversized BigInts to strings', async () => {
    const wb = await buildGridWorkbook(bigIntData, ['name', 'total', 'qty'])
    const ws = wb.getWorksheet(1)!
    expect(ws.getCell('B2').value).toBe(1234567890123) // safe -> Number
    expect(ws.getCell('C2').value).toBe(5)
    expect(ws.getCell('B3').value).toBe('9007199254740993') // oversized -> string
  })
})

const samplePivotData: PivotExportData = {
  headers: [
    ['East', 'East', 'West', 'West'],
    ['Q1', 'Q2', 'Q1', 'Q2'],
  ],
  rowHeaders: [['Widgets'], ['Gadgets']],
  data: [
    [{ formattedValue: '100' }, { formattedValue: '200' }, { formattedValue: '150' }, { formattedValue: '250' }],
    [{ formattedValue: '110' }, { formattedValue: '210' }, { formattedValue: '160' }, { formattedValue: '260' }],
  ],
  rowTotals: [{ formattedValue: '700' }, { formattedValue: '740' }],
  columnTotals: [
    { formattedValue: '210' },
    { formattedValue: '410' },
    { formattedValue: '310' },
    { formattedValue: '510' },
  ],
  grandTotal: { formattedValue: '1440' },
  showRowTotals: true,
  showColumnTotals: true,
}

// ---------------------------------------------------------------------------
// Grid workbook tests
// ---------------------------------------------------------------------------

describe('buildGridWorkbook', () => {
  it('header row contains correct column names', async () => {
    const workbook = await buildGridWorkbook(sampleData, sampleColumns)
    const worksheet = workbook.worksheets[0]
    const headerRow = worksheet.getRow(1)

    const headers: string[] = []
    headerRow.eachCell((cell) => {
      headers.push(String(cell.value))
    })

    expect(headers).toEqual(sampleColumns)
  })

  it('workbook has correct row count (header + N data rows)', async () => {
    const workbook = await buildGridWorkbook(sampleData, sampleColumns)
    const worksheet = workbook.worksheets[0]

    // rowCount includes all used rows
    expect(worksheet.rowCount).toBe(sampleData.length + 1)
  })

  it('row 2 matches the first data record', async () => {
    const workbook = await buildGridWorkbook(sampleData, sampleColumns)
    const worksheet = workbook.worksheets[0]
    const dataRow = worksheet.getRow(2)

    const values: unknown[] = []
    dataRow.eachCell((cell) => {
      values.push(cell.value)
    })

    const firstRecord = sampleData[0]
    expect(values[0]).toBe(firstRecord.name)
    expect(values[1]).toBe(firstRecord.age)
    expect(values[2]).toBe(firstRecord.city)
  })

  it('header row cells are bold', async () => {
    const workbook = await buildGridWorkbook(sampleData, sampleColumns)
    const worksheet = workbook.worksheets[0]
    const headerRow = worksheet.getRow(1)

    headerRow.eachCell((cell) => {
      expect(cell.font?.bold).toBe(true)
    })
  })

  it('uses custom sheetName option', async () => {
    const workbook = await buildGridWorkbook(sampleData, sampleColumns, { sheetName: 'MySheet' })
    expect(workbook.worksheets[0].name).toBe('MySheet')
  })

  it('handles empty data without throwing', async () => {
    const workbook = await buildGridWorkbook([], sampleColumns)
    const worksheet = workbook.worksheets[0]
    expect(worksheet.rowCount).toBe(1) // header only
  })

  it('applies numberFormats to matching columns', async () => {
    const priceData = [{ name: 'Widget', price: 9.99 }]
    const workbook = await buildGridWorkbook(priceData, ['name', 'price'], {
      numberFormats: { price: '#,##0.00' },
    })
    const worksheet = workbook.worksheets[0]
    // Row 2, column 2 is the price cell
    const priceCell = worksheet.getRow(2).getCell(2)
    expect(priceCell.numFmt).toBe('#,##0.00')
  })
})

// ---------------------------------------------------------------------------
// Pivot workbook tests
// ---------------------------------------------------------------------------

describe('buildPivotWorkbook', () => {
  it('east group merges exactly B1:C1 and West group merges exactly D1:E1 — totals column F1 is not merged', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )
    const worksheet = workbook.worksheets[0]

    // 'East' spans B1:C1
    expect(worksheet.getCell('B1').isMerged).toBe(true)
    expect(worksheet.getCell('C1').isMerged).toBe(true)

    // 'West' spans D1:E1
    expect(worksheet.getCell('D1').isMerged).toBe(true)
    expect(worksheet.getCell('E1').isMerged).toBe(true)

    // The totals column (F1) is NOT part of any merge
    expect(worksheet.getCell('F1').isMerged).toBe(false)

    // Verify the exact merge ranges (worksheet.model.merges is a string[])
    const merges = ((worksheet.model as { merges?: string[] }).merges ?? []) as string[]
    expect(merges).toContain('B1:C1')
    expect(merges).toContain('D1:E1')
    expect(merges.some(m => m.includes('F1'))).toBe(false)
  })

  it('data cells are at exact addresses: B3=100, F3=row total 700, F5=grand total 1440', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )
    const worksheet = workbook.worksheets[0]

    // Layout: 2 header rows, then data rows starting at row 3.
    // Col A = row-field (product), cols B-E = 4 data cols, col F = row total.
    expect(String(worksheet.getCell('B3').value)).toBe('100')
    expect(String(worksheet.getCell('C3').value)).toBe('200')
    expect(String(worksheet.getCell('D3').value)).toBe('150')
    expect(String(worksheet.getCell('E3').value)).toBe('250')

    // Row total for Widgets is in the trailing column (F3)
    expect(String(worksheet.getCell('F3').value)).toBe('700')

    // Row total for Gadgets (F4)
    expect(String(worksheet.getCell('F4').value)).toBe('740')

    // Grand total is in F5 (column totals row, trailing column)
    expect(String(worksheet.getCell('F5').value)).toBe('1440')
  })

  it('the totals column header (F2) is labeled "Total" on the deepest header level', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )
    const worksheet = workbook.worksheets[0]

    // Row 2 is the deepest (last) header level — F2 must have the totals label
    expect(String(worksheet.getCell('F2').value)).toBe('Total')

    // Row 1 is the upper header level — F1 should be empty (not labeled)
    expect(String(worksheet.getCell('F1').value ?? '')).toBe('')
  })

  it('header column count equals data row column count', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )
    const worksheet = workbook.worksheets[0]

    // Count non-null cells in deepest header row (row 2) and first data row (row 3)
    const headerCellCount = worksheet.getRow(2).cellCount
    const dataCellCount = worksheet.getRow(3).cellCount
    expect(headerCellCount).toBe(dataCellCount)
  })

  it('column totals row (last row) has bold cells', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )
    const worksheet = workbook.worksheets[0]
    const lastRow = worksheet.getRow(worksheet.rowCount)

    lastRow.eachCell((cell) => {
      if (cell.value !== null && cell.value !== '') {
        expect(cell.font?.bold).toBe(true)
      }
    })
  })

  it('worksheet has correct number of data rows', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )
    const worksheet = workbook.worksheets[0]
    // 2 header rows + 2 data rows + 1 totals row = 5
    expect(worksheet.rowCount).toBe(5)
  })

  // -------------------------------------------------------------------------
  // Two-sheet workbook: with sourceData
  // -------------------------------------------------------------------------

  it('with sourceData: workbook has exactly 2 worksheets named "Pivot" and "Source Data"', async () => {
    const sourceData = {
      rows: [
        { product: 'Widgets', region: 'East', quarter: 'Q1', sales: 100 },
        { product: 'Gadgets', region: 'East', quarter: 'Q1', sales: 110 },
      ],
      columns: ['product', 'region', 'quarter', 'sales'],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    expect(workbook.worksheets).toHaveLength(2)
    expect(workbook.worksheets[0].name).toBe('Pivot')
    expect(workbook.worksheets[1].name).toBe('Source Data')
  })

  it('with sourceData: Source Data sheet has an Excel Table named "SourceData"', async () => {
    const sourceData = {
      rows: [
        { product: 'Widgets', region: 'East', quarter: 'Q1', sales: 100 },
        { product: 'Gadgets', region: 'East', quarter: 'Q1', sales: 110 },
      ],
      columns: ['product', 'region', 'quarter', 'sales'],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    const sourceSheet = workbook.worksheets[1]
    const table = sourceSheet.getTable('SourceData')
    expect(table).toBeDefined()
  })

  it('with sourceData: Source Data header row matches sourceData.columns', async () => {
    const sourceData = {
      rows: [
        { product: 'Widgets', region: 'East', quarter: 'Q1', sales: 100 },
      ],
      columns: ['product', 'region', 'quarter', 'sales'],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    const sourceSheet = workbook.worksheets[1]
    // In an ExcelJS table, row 1 is the header row
    const headerValues: string[] = []
    sourceSheet.getRow(1).eachCell(cell => headerValues.push(String(cell.value)))
    expect(headerValues).toEqual(['product', 'region', 'quarter', 'sales'])
  })

  it('with sourceData: A2 contains the first data row first column value', async () => {
    const sourceData = {
      rows: [
        { product: 'Widgets', region: 'East', quarter: 'Q1', sales: 100 },
        { product: 'Gadgets', region: 'West', quarter: 'Q2', sales: 260 },
      ],
      columns: ['product', 'region', 'quarter', 'sales'],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    const sourceSheet = workbook.worksheets[1]
    // A2 = first data row, first column (product = 'Widgets')
    expect(String(sourceSheet.getCell('A2').value)).toBe('Widgets')
    // D3 = second data row, fourth column (sales = 260)
    expect(String(sourceSheet.getCell('D3').value)).toBe('260')
  })

  it('with sourceData: Source Data sheet has correct data row count', async () => {
    const rows = [
      { product: 'Widgets', sales: 100 },
      { product: 'Gadgets', sales: 110 },
      { product: 'Doohickeys', sales: 90 },
    ]
    const sourceData = { rows, columns: ['product', 'sales'] }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    const sourceSheet = workbook.worksheets[1]
    // 1 header row + 3 data rows = 4
    expect(sourceSheet.rowCount).toBe(4)
  })

  // -------------------------------------------------------------------------
  // Without sourceData: single sheet
  // -------------------------------------------------------------------------

  it('without sourceData: workbook has exactly 1 worksheet named "Pivot"', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )

    expect(workbook.worksheets).toHaveLength(1)
    expect(workbook.worksheets[0].name).toBe('Pivot')
  })

  it('without sourceData: Pivot sheet structure is unchanged (5 rows)', async () => {
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
    )

    expect(workbook.worksheets[0].rowCount).toBe(5)
  })

  // -------------------------------------------------------------------------
  // Empty rows edge case
  // -------------------------------------------------------------------------

  it('sourceData with empty rows: produces only 1 worksheet (no Source Data sheet added)', async () => {
    const sourceData = {
      rows: [],
      columns: ['product', 'region'],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    // Empty rows + valid columns => hasSourceData is false => single sheet
    expect(workbook.worksheets).toHaveLength(1)
    expect(workbook.worksheets[0].name).toBe('Pivot')
  })

  it('sourceData with empty columns: produces only 1 worksheet', async () => {
    const sourceData = {
      rows: [{ product: 'Widgets' }],
      columns: [],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    expect(workbook.worksheets).toHaveLength(1)
  })

  // -------------------------------------------------------------------------
  // Duplicate column names edge case
  // -------------------------------------------------------------------------

  it('sourceData with duplicate column names: de-duplicates headers', async () => {
    const sourceData = {
      rows: [
        { name: 'Alice', name2: 'Smith' },
      ],
      columns: ['name', 'name', 'name'],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    const sourceSheet = workbook.worksheets[1]
    const headerValues: string[] = []
    sourceSheet.getRow(1).eachCell(cell => headerValues.push(String(cell.value)))
    // First occurrence keeps original name, subsequent ones get _2, _3, etc.
    expect(headerValues).toEqual(['name', 'name_2', 'name_3'])
  })

  it('sourceData with empty column names: fills with Col1, Col2, etc.', async () => {
    const sourceData = {
      rows: [
        { '': 'val1' },
      ],
      columns: ['', '', 'real'],
    }
    const workbook = await buildPivotWorkbook(
      samplePivotData,
      ['product'],
      ['region'],
      [],
      {},
      sourceData,
    )

    const sourceSheet = workbook.worksheets[1]
    const headerValues: string[] = []
    sourceSheet.getRow(1).eachCell(cell => headerValues.push(String(cell.value)))
    expect(headerValues).toEqual(['Col1', 'Col2', 'real'])
  })
})

// ---------------------------------------------------------------------------
// License tests
// ---------------------------------------------------------------------------

describe('canUseXlsxExport', () => {
  it('returns false for free license', () => {
    const freeInfo = getFreeLicenseInfo()
    expect(canUseXlsxExport(freeInfo)).toBe(false)
  })

  it('returns true for demo license', () => {
    // getDemoLicenseInfo requires the correct demo secret hash, which is not
    // available in unit tests. Test the license shape directly instead.
    const demoLicenseDirectly = {
      type: 'free' as const,
      isValid: true,
      features: {
        pivot: true,
        advancedAggregations: true,
        percentageMode: true,
        sessionPersistence: true,
        noWatermark: false,
        charts: true,
        aiAnalyst: true,
        drillThrough: true,
        xlsxExport: true,
      },
    }
    expect(canUseXlsxExport(demoLicenseDirectly)).toBe(true)
  })

  it('returns false for license with xlsxExport: false', () => {
    const customInfo = {
      type: 'free' as const,
      isValid: true,
      features: {
        pivot: true,
        advancedAggregations: false,
        percentageMode: false,
        sessionPersistence: false,
        noWatermark: false,
        charts: false,
        aiAnalyst: false,
        drillThrough: false,
        xlsxExport: false,
      },
    }
    expect(canUseXlsxExport(customInfo)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// XLSX read & inspect tests (multi-sheet, README, headerless 1-column sheets)
// ---------------------------------------------------------------------------

describe('inspectXlsxBuffer & readXlsxBuffer', () => {
  it('inspects all sheets beyond 6 and extracts README sheet lines', async () => {
    const wb = new ExcelJS.Workbook()
    const readme = wb.addWorksheet('README')
    readme.addRow(['Sheet', 'Description'])
    readme.addRow(['D-SE-acetyl', 'Significant acetylproteomics genes'])
    readme.addRow(['F-SS-phospho', 'Phospho FDR by gene'])
    for (let i = 1; i <= 7; i++) {
      const ws = wb.addWorksheet(`Sheet_${i}`)
      ws.addRow(['gene', 'fdr'])
      ws.addRow([`G${i}`, 0.01 * i])
    }
    const buf = new Uint8Array(await wb.xlsx.writeBuffer())
    const info = await inspectXlsxBuffer(buf)

    expect(info.sheetNames).toHaveLength(8)
    expect(info.sheets).toHaveLength(8)
    expect(info.sheets?.[0].name).toBe('README')
    expect(info.sheets?.[0].readmeLines?.join(' ')).toContain('D-SE-acetyl: Significant acetylproteomics genes')
    expect(info.sheets?.[7].name).toBe('Sheet_7')
    expect(info.sheets?.[7].columns).toEqual(['gene', 'fdr'])
  })

  it('keeps all rows on headerless 1-column identifier and numeric sheets', async () => {
    const wb = new ExcelJS.Workbook()
    const genes = wb.addWorksheet('D-SE-acetyl')
    const expected = ['BRD8', 'DHX15', 'CBX3', 'TP53', 'PLK1', 'CHEK2']
    for (const g of expected)
      genes.addRow([g])

    const nums = wb.addWorksheet('Scores')
    nums.addRow([10])
    nums.addRow([20])
    nums.addRow([30])

    const buf = new Uint8Array(await wb.xlsx.writeBuffer())

    const geneRes = await readXlsxBuffer(buf, 'D-SE-acetyl')
    expect(geneRes.headerless).toBe(true)
    expect(geneRes.headerRow).toBe(0)
    expect(geneRes.rows).toHaveLength(expected.length)
    expect(geneRes.rows.map(r => r.value)).toEqual(expected)

    const numRes = await readXlsxBuffer(buf, 'Scores')
    expect(numRes.headerless).toBe(true)
    expect(numRes.rows).toHaveLength(3)
    expect(numRes.rows.map(r => r.value)).toEqual([10, 20, 30])
  })

  it('preserves row 1 as header on 1-column sheets with a real header', async () => {
    const wb = new ExcelJS.Workbook()

    const named = wb.addWorksheet('Named')
    named.addRow(['Gene'])
    named.addRow(['BRD8'])
    named.addRow(['DHX15'])

    const boldHdr = wb.addWorksheet('BoldHdr')
    const r1 = boldHdr.addRow(['AlphaCode'])
    r1.getCell(1).font = { bold: true }
    boldHdr.addRow(['BRD8'])
    boldHdr.addRow(['DHX15'])

    const multiWord = wb.addWorksheet('MultiWord')
    multiWord.addRow(['Significant Gene'])
    multiWord.addRow(['BRD8'])
    multiWord.addRow(['DHX15'])

    const strToNum = wb.addWorksheet('StrToNum')
    strToNum.addRow(['Measurement'])
    strToNum.addRow([1.5])
    strToNum.addRow([2.5])

    const buf = new Uint8Array(await wb.xlsx.writeBuffer())

    for (const [sheet, col] of [['Named', 'Gene'], ['BoldHdr', 'AlphaCode'], ['MultiWord', 'Significant Gene'], ['StrToNum', 'Measurement']] as const) {
      const res = await readXlsxBuffer(buf, sheet)
      expect(res.headerless, sheet).toBeUndefined()
      expect(res.headerRow, sheet).toBe(1)
      expect(res.rows, sheet).toHaveLength(2)
      expect(Object.keys(res.rows[0]), sheet).toEqual([col])
    }
  })
})
