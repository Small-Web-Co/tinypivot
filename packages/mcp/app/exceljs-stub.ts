/**
 * Lightweight zero-dependency OOXML (.xlsx) implementation of the ExcelJS
 * Workbook subset used by `@smallwebco/tinypivot-core` (`buildGridWorkbook`
 * and `buildPivotWorkbook`).
 *
 * Keeps the single-file `ui://tinypivot/app.html` bundle ~1.2 MB lighter than
 * bundling full `exceljs` while delivering real, styled `.xlsx` downloads
 * (multiple sheets, frozen headers, bold shaded header/total rows, merged
 * pivot headers, column widths, auto-filters, and typed numeric/date cells)
 * inside both TinyPivot Studio and inline MCP App iframes.
 */

interface CellFont {
  bold?: boolean
}

interface CellFill {
  type?: string
  pattern?: string
  fgColor?: { argb?: string }
}

interface ColumnDef {
  header?: string
  key?: string
  width?: number
}

interface WorksheetView {
  state?: 'frozen' | 'normal' | 'split'
  xSplit?: number
  ySplit?: number
}

interface TableDef {
  name: string
  ref?: string
  headerRow?: boolean
  columns: Array<{ name: string, filterButton?: boolean }>
  rows: unknown[][]
}

interface StyleKey {
  numFmtId: number
  fontId: number
  fillId: number
}

const INVALID_SHEET_CHARS_RE = /[[\]:*?/\\]/g
const EXCEL_EPOCH_OFFSET_DAYS = 25569
const MS_PER_DAY = 86_400_000
const DEFAULT_DATE_FMT = 'yyyy-mm-dd'
const TABLE_HEADER_FILL_ARGB = 'FFEEEEEE'

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++)
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < bytes.length; i++)
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

function stripInvalidXmlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    const isInvalidCtrl = (code < 0x20 && code !== 0x09 && code !== 0x0A && code !== 0x0D) || code === 0xFFFE || code === 0xFFFF
    if (!isInvalidCtrl)
      out += value[i]
  }
  return out
}

function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function colNumberToLetters(col: number): string {
  let n = col
  let letters = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    letters = String.fromCharCode(65 + rem) + letters
    n = Math.floor((n - 1) / 26)
  }
  return letters || 'A'
}

function cellRef(row: number, col: number): string {
  return `${colNumberToLetters(col)}${row}`
}

function parseCellRef(ref: string): { row: number, col: number } {
  const match = /^([A-Z]+)(\d+)$/i.exec(ref.trim())
  if (!match)
    return { row: 1, col: 1 }
  let col = 0
  for (const ch of match[1].toUpperCase())
    col = col * 26 + (ch.charCodeAt(0) - 64)
  return { row: Math.max(1, Number(match[2])), col: Math.max(1, col) }
}

function sanitizeSheetName(name: string, used: Set<string>): string {
  const cleaned = name.replace(INVALID_SHEET_CHARS_RE, ' ').trim().slice(0, 31) || 'Sheet1'
  if (!used.has(cleaned.toLowerCase())) {
    used.add(cleaned.toLowerCase())
    return cleaned
  }
  for (let suffix = 2; suffix < 1000; suffix++) {
    const tag = `_${suffix}`
    const candidate = `${cleaned.slice(0, 31 - tag.length)}${tag}`
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase())
      return candidate
    }
  }
  return `Sheet_${used.size + 1}`
}

function normalizeArgb(argb: string | undefined): string | null {
  if (!argb)
    return null
  const hex = argb.replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{8}$/.test(hex))
    return hex
  if (/^[0-9A-F]{6}$/.test(hex))
    return `FF${hex}`
  return null
}

class StyleRegistry {
  private readonly customNumFmts: Array<{ id: number, code: string }> = []
  private readonly numFmtMap = new Map<string, number>()
  private readonly fillArgbs: string[] = []
  private readonly fillMap = new Map<string, number>()
  private readonly xfs: StyleKey[] = [{ numFmtId: 0, fontId: 0, fillId: 0 }]
  private readonly xfMap = new Map<string, number>([['0|0|0', 0]])

  registerStyle(cell: LiteCell, defaultNumFmt?: string): number {
    const fmt = cell.numFmt ?? defaultNumFmt
    const numFmtId = fmt ? this.getNumFmtId(fmt) : 0
    const fontId = cell.font?.bold ? 1 : 0
    const argb = normalizeArgb(cell.fill?.fgColor?.argb)
    const fillId = argb ? this.getFillId(argb) : 0
    const key = `${numFmtId}|${fontId}|${fillId}`
    const existing = this.xfMap.get(key)
    if (existing !== undefined)
      return existing
    const idx = this.xfs.length
    this.xfs.push({ numFmtId, fontId, fillId })
    this.xfMap.set(key, idx)
    return idx
  }

  private getNumFmtId(code: string): number {
    const existing = this.numFmtMap.get(code)
    if (existing !== undefined)
      return existing
    const id = 164 + this.customNumFmts.length
    this.customNumFmts.push({ id, code })
    this.numFmtMap.set(code, id)
    return id
  }

  private getFillId(argb: string): number {
    const existing = this.fillMap.get(argb)
    if (existing !== undefined)
      return existing
    // OOXML reserves fillId 0 (none) and 1 (gray125).
    const id = 2 + this.fillArgbs.length
    this.fillArgbs.push(argb)
    this.fillMap.set(argb, id)
    return id
  }

  toXml(): string {
    const numFmtsXml = this.customNumFmts.length > 0
      ? `<numFmts count="${this.customNumFmts.length}">${this.customNumFmts.map(f => `<numFmt numFmtId="${f.id}" formatCode="${escapeXml(f.code)}"/>`).join('')}</numFmts>`
      : ''
    const fillsXml = [
      '<fill><patternFill patternType="none"/></fill>',
      '<fill><patternFill patternType="gray125"/></fill>',
      ...this.fillArgbs.map(rgb => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`),
    ].join('')
    const xfsXml = this.xfs
      .map((xf) => {
        const attrs = [
          `numFmtId="${xf.numFmtId}"`,
          `fontId="${xf.fontId}"`,
          `fillId="${xf.fillId}"`,
          'borderId="0"',
          'xfId="0"',
          xf.numFmtId ? 'applyNumberFormat="1"' : '',
          xf.fontId ? 'applyFont="1"' : '',
          xf.fillId ? 'applyFill="1"' : '',
        ].filter(Boolean).join(' ')
        return `<xf ${attrs}/>`
      })
      .join('')

    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      numFmtsXml,
      '<fonts count="2">',
      '<font><sz val="11"/><name val="Calibri"/></font>',
      '<font><b/><sz val="11"/><name val="Calibri"/></font>',
      '</fonts>',
      `<fills count="${2 + this.fillArgbs.length}">${fillsXml}</fills>`,
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
      `<cellXfs count="${this.xfs.length}">${xfsXml}</cellXfs>`,
      '</styleSheet>',
    ].join('')
  }
}

class LiteCell {
  value: unknown
  font?: CellFont
  fill?: CellFill
  numFmt?: string

  constructor(value: unknown) {
    this.value = value
  }
}

class LiteRow {
  readonly number: number
  readonly cells = new Map<number, LiteCell>()

  constructor(number: number) {
    this.number = number
  }

  setValues(values: unknown[], startCol = 1): void {
    for (let i = 0; i < values.length; i++)
      this.cells.set(startCol + i, new LiteCell(values[i]))
  }

  eachCell(cb: (cell: LiteCell, colNumber: number) => void): void {
    const cols = [...this.cells.keys()].sort((a, b) => a - b)
    for (const col of cols) {
      const cell = this.cells.get(col)
      if (cell)
        cb(cell, col)
    }
  }
}

function serializeCellXml(rowNum: number, colNum: number, cell: LiteCell, styles: StyleRegistry): string {
  const ref = cellRef(rowNum, colNum)
  const raw = cell.value

  if (raw === null || raw === undefined || raw === '') {
    const s = styles.registerStyle(cell)
    return s > 0 ? `<c r="${ref}" s="${s}"/>` : ''
  }

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const s = styles.registerStyle(cell)
    const sAttr = s > 0 ? ` s="${s}"` : ''
    return `<c r="${ref}"${sAttr}><v>${raw}</v></c>`
  }

  if (typeof raw === 'boolean') {
    const s = styles.registerStyle(cell)
    const sAttr = s > 0 ? ` s="${s}"` : ''
    return `<c r="${ref}" t="b"${sAttr}><v>${raw ? 1 : 0}</v></c>`
  }

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const serial = raw.getTime() / MS_PER_DAY + EXCEL_EPOCH_OFFSET_DAYS
    const s = styles.registerStyle(cell, DEFAULT_DATE_FMT)
    return `<c r="${ref}" s="${s}"><v>${serial}</v></c>`
  }

  const s = styles.registerStyle(cell)
  const sAttr = s > 0 ? ` s="${s}"` : ''
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t xml:space="preserve">${escapeXml(String(raw))}</t></is></c>`
}

class LiteWorksheet {
  readonly name: string
  views: WorksheetView[] = []
  private readonly rows = new Map<number, LiteRow>()
  private readonly merges: string[] = []
  private autoFilterRef: string | null = null
  private _columns: ColumnDef[] = []
  private maxRow = 0

  constructor(name: string) {
    this.name = name
  }

  get columns(): ColumnDef[] {
    return this._columns
  }

  set columns(defs: ColumnDef[]) {
    this._columns = defs
    if (defs.some(col => col.header !== undefined)) {
      const headerRow = this.getRow(1)
      headerRow.setValues(defs.map(col => col.header ?? ''))
    }
  }

  getRow(rowNumber: number): LiteRow {
    let row = this.rows.get(rowNumber)
    if (!row) {
      row = new LiteRow(rowNumber)
      this.rows.set(rowNumber, row)
      if (rowNumber > this.maxRow)
        this.maxRow = rowNumber
    }
    return row
  }

  addRow(values: unknown[]): LiteRow {
    const row = this.getRow(this.maxRow + 1)
    row.setValues(values)
    return row
  }

  mergeCells(startRow: number, startCol: number, endRow: number, endCol: number): void {
    this.merges.push(`${cellRef(startRow, startCol)}:${cellRef(endRow, endCol)}`)
  }

  addTable(def: TableDef): void {
    const start = parseCellRef(def.ref ?? 'A1')
    let curRow = start.row

    if (def.headerRow !== false) {
      const headerRow = this.getRow(curRow)
      headerRow.setValues(def.columns.map(c => c.name), start.col)
      headerRow.eachCell((cell) => {
        cell.font = { bold: true }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TABLE_HEADER_FILL_ARGB } }
      })
      curRow += 1
    }

    for (const dataValues of def.rows) {
      const row = this.getRow(curRow)
      row.setValues(dataValues, start.col)
      curRow += 1
    }

    if (def.columns.length > 0 && curRow > start.row) {
      const endCol = start.col + def.columns.length - 1
      const endRow = curRow - 1
      this.autoFilterRef = `${cellRef(start.row, start.col)}:${cellRef(endRow, endCol)}`
    }
  }

  toXml(styles: StyleRegistry, isFirstSheet: boolean): string {
    const frozen = this.views.find(v => v.state === 'frozen' && ((v.xSplit ?? 0) > 0 || (v.ySplit ?? 0) > 0))
    const paneXml = frozen
      ? `<pane${frozen.xSplit ? ` xSplit="${frozen.xSplit}"` : ''}${frozen.ySplit ? ` ySplit="${frozen.ySplit}"` : ''} topLeftCell="${cellRef((frozen.ySplit ?? 0) + 1, (frozen.xSplit ?? 0) + 1)}" activePane="bottomLeft" state="frozen"/>`
      : ''
    const sheetViewsXml = `<sheetViews><sheetView${isFirstSheet ? ' tabSelected="1"' : ''} workbookViewId="0">${paneXml}</sheetView></sheetViews>`

    const colEntries = this._columns
      .map((col, idx) => col.width ? `<col min="${idx + 1}" max="${idx + 1}" width="${col.width}" customWidth="1"/>` : '')
      .filter(Boolean)
    const colsXml = colEntries.length > 0 ? `<cols>${colEntries.join('')}</cols>` : ''

    const rowNumbers = [...this.rows.keys()].sort((a, b) => a - b)
    const rowsXml = rowNumbers
      .map((rowNum) => {
        const row = this.rows.get(rowNum)!
        const cols = [...row.cells.keys()].sort((a, b) => a - b)
        const cellsXml = cols
          .map(colNum => serializeCellXml(rowNum, colNum, row.cells.get(colNum)!, styles))
          .filter(Boolean)
          .join('')
        return cellsXml ? `<row r="${rowNum}">${cellsXml}</row>` : ''
      })
      .filter(Boolean)
      .join('')

    const filterXml = this.autoFilterRef ? `<autoFilter ref="${this.autoFilterRef}"/>` : ''
    const mergesXml = this.merges.length > 0
      ? `<mergeCells count="${this.merges.length}">${this.merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
      : ''

    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      sheetViewsXml,
      colsXml,
      `<sheetData>${rowsXml}</sheetData>`,
      filterXml,
      mergesXml,
      '</worksheet>',
    ].join('')
  }
}

function buildStoredZip(entries: Array<{ name: string, data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const crc = crc32(entry.data)
    const size = entry.data.length

    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034B50, true)
    lv.setUint16(4, 20, true) // version needed
    lv.setUint16(6, 0x0800, true) // UTF-8 filename flag
    lv.setUint16(8, 0, true) // compression method 0 (stored)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, size, true)
    lv.setUint32(22, size, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    localParts.push(local, entry.data)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014B50, true)
    cv.setUint16(4, 20, true) // version made by
    cv.setUint16(6, 20, true) // version needed
    cv.setUint16(8, 0x0800, true) // UTF-8
    cv.setUint16(10, 0, true) // stored
    cv.setUint32(16, crc, true)
    cv.setUint32(20, size, true)
    cv.setUint32(24, size, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)

    offset += local.length + size
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054B50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const totalLen = offset + centralSize + eocd.length
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

export class Workbook {
  private readonly sheets: LiteWorksheet[] = []
  private readonly usedNames = new Set<string>()

  readonly xlsx = {
    writeBuffer: async (): Promise<ArrayBuffer> => {
      const encoder = new TextEncoder()
      const styles = new StyleRegistry()
      const sheets = this.sheets.length > 0 ? this.sheets : [new LiteWorksheet('Sheet1')]

      const sheetEntries = sheets.map((sheet, idx) => ({
        index: idx + 1,
        name: sheet.name,
        xml: sheet.toXml(styles, idx === 0),
      }))

      const contentTypesXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        ...sheetEntries.map(s => `<Override PartName="/xl/worksheets/sheet${s.index}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
        '</Types>',
      ].join('')

      const rootRelsXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
        '</Relationships>',
      ].join('')

      const workbookXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
        `<sheets>${sheetEntries.map(s => `<sheet name="${escapeXml(s.name)}" sheetId="${s.index}" r:id="rId${s.index}"/>`).join('')}</sheets>`,
        '</workbook>',
      ].join('')

      const stylesRelId = sheetEntries.length + 1
      const workbookRelsXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        ...sheetEntries.map(s => `<Relationship Id="rId${s.index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.index}.xml"/>`),
        `<Relationship Id="rId${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
        '</Relationships>',
      ].join('')

      const zipBytes = buildStoredZip([
        { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
        { name: '_rels/.rels', data: encoder.encode(rootRelsXml) },
        { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
        { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRelsXml) },
        { name: 'xl/styles.xml', data: encoder.encode(styles.toXml()) },
        ...sheetEntries.map(s => ({
          name: `xl/worksheets/sheet${s.index}.xml`,
          data: encoder.encode(s.xml),
        })),
      ])

      return zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength) as ArrayBuffer
    },
  }

  addWorksheet(name = 'Sheet1'): LiteWorksheet {
    const safeName = sanitizeSheetName(name, this.usedNames)
    const sheet = new LiteWorksheet(safeName)
    this.sheets.push(sheet)
    return sheet
  }
}

export default { Workbook }
