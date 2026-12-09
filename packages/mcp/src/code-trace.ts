/**
 * Browser-safe parser and formatter for `{ code: "..." }` / `codemode` / sandbox script payloads.
 * Kept free of `node:*` imports so both the server trace harvester (`agent-trace.ts`) and the
 * Studio browser bundle (`lineage.ts`, `SqlPane.tsx`) share identical extraction and formatting.
 */

export type CodeTraceLanguage = 'sql' | 'javascript' | 'typescript' | 'python' | 'bash' | 'json' | 'text'

export interface UnwrappedCodePayload {
  code: string
  wrapperKey?: string
  extraFields: Record<string, unknown>
  wasJsonWrapped: boolean
}

export interface ExtractedEmbeddedSql {
  sql: string
  toolHint: string
  outputFile?: string
}

export interface ExtractedCodeWorkup {
  code: string
  formattedCode: string
  language: CodeTraceLanguage
  wasJsonWrapped: boolean
  sqlQueries: ExtractedEmbeddedSql[]
  readFiles: string[]
  writeFiles: string[]
  filters: string[]
  /** True when the script performs filtering, grouping, joining, or data transformation beyond running SQL. */
  hasPostSqlTransform: boolean
  hasNonSqlDataLogic: boolean
}

const CODE_FIELD_KEYS = [
  'code',
  'script',
  'source_code',
  'python',
  'python_code',
  'js',
  'javascript',
  'typescript',
  'ts',
  'command',
  'cmd',
] as const

const SQL_FIELD_KEYS = ['sql', 'statement', 'sql_query', 'query'] as const
const OUTPUT_PATH_KEYS = ['output_path', 'output_file', 'file_path', 'filePath', 'destination', 'save_to'] as const

const DATA_EXT_RE = /\.(?:csv|tsv|parquet|pq|jsonl|ndjson|json|xlsx|xls)$/i
const DATA_PATH_IN_TEXT_RE = /'([^'\n]+\.(?:csv|tsv|parquet|pq|jsonl|ndjson|json|xlsx|xls))'|"([^"\n]+\.(?:csv|tsv|parquet|pq|jsonl|ndjson|json|xlsx|xls))"|((?:\/|\.\.?\/|~\/)[\w./-]+\.(?:csv|tsv|parquet|pq|jsonl|ndjson|json|xlsx|xls))/gi

const STANDALONE_SQL_START_RE = /^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*(?:WITH\s+(?:RECURSIVE\s+)?["`[\w]+\s+AS\s*\(|SELECT\s+[\s\S]+\bFROM\b|SELECT\s+(?:COUNT|SUM|AVG|MIN|MAX|DISTINCT|CURRENT_)\b|EXPLAIN\b|SHOW\s+\w+|DESCRIBE\s+\S+|DESC\s+\S+|PRAGMA\s+\w+|\\d\w*(?:\s+\S+)?|COPY\s*\(|\\copy\s*\()/i
const EMBEDDED_SQL_VALID_RE = /^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*(?:WITH\s+(?:RECURSIVE\s+)?["`[\w]+\s+AS\s*\(|SELECT\s+[\s\S]+\bFROM\b|SELECT\s+(?:COUNT|SUM|AVG|MIN|MAX|DISTINCT)\s*\(|EXPLAIN\b|SHOW\s+(?:TABLES|SCHEMAS|DATABASES|COLUMNS|VIEWS)\b|DESCRIBE\s+\S+|PRAGMA\s+\w+|\\d\w*\s+\S+|COPY\s*\(|\\copy\s*\()/i
const ANALYTICAL_SQL_RE = /^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*(?:WITH\b[\s\S]+\bSELECT\b|SELECT\b[\s\S]+\bFROM\b|COPY\s*\([\s\S]+\bSELECT\b|\\copy\s*\([\s\S]+\bSELECT\b)/i
const NON_SQL_SCRIPT_MARKERS_RE = /\b(?:await\s+tools\b|tools\.\w+\s*\(|tools\[['"]|(?:const|let|var)\s+[\w{[\s,]+\s*=|fs\.(?:write|read|copy|append)\w*\s*\(|import\s+(?:pandas|polars|duckdb|csv|json|os|sys)\b|pd\.read_\w+\s*\(|\.to_csv\s*\()\b/

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val))
}

function decodeJsonEscapedSlice(src: string, startAfterQuote: number): string {
  let out = ''
  let i = startAfterQuote
  while (i < src.length) {
    const ch = src[i]
    if (ch === '"')
      break
    if (ch !== '\\') {
      out += ch
      i++
      continue
    }
    const next = src[i + 1]
    if (next === undefined)
      break
    if (next === 'n') {
      out += '\n'
    }
    else if (next === 'r') {
      out += '\r'
    }
    else if (next === 't') {
      out += '\t'
    }
    else if (next === '"' || next === '\\' || next === '/') {
      out += next
    }
    else if (next === 'u' && /^[\da-f]{4}$/i.test(src.slice(i + 2, i + 6))) {
      out += String.fromCharCode(Number.parseInt(src.slice(i + 2, i + 6), 16))
      i += 4
    }
    else {
      out += next
    }
    i += 2
  }
  return out
}

function unwrapTruncatedJsonCode(trimmed: string): UnwrappedCodePayload | null {
  const allKeys = [...CODE_FIELD_KEYS, ...SQL_FIELD_KEYS].join('|')
  const keyRe = new RegExp(`"(${allKeys})"\\s*:\\s*"`)
  const match = keyRe.exec(trimmed)
  if (!match)
    return null
  const startIdx = match.index + match[0].length
  const decoded = decodeJsonEscapedSlice(trimmed, startIdx)
  if (!decoded.trim())
    return null
  return {
    code: decoded,
    wrapperKey: match[1],
    extraFields: {},
    wasJsonWrapped: true,
  }
}

function extractFromRecord(obj: Record<string, unknown>, wasJsonWrapped: boolean): UnwrappedCodePayload | null {
  for (const key of [...CODE_FIELD_KEYS, ...SQL_FIELD_KEYS]) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      const extraFields: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(obj)) {
        if (k !== key)
          extraFields[k] = v
      }
      return { code: val, wrapperKey: key, extraFields, wasJsonWrapped }
    }
  }
  return null
}

/**
 * Unwraps `{ code: "..." }`, `{ script: "..." }`, or `{ sql: "..." }` payloads whether passed as a
 * live tool-input object or a JSON-serialized string (including legacy 4000-char truncated JSON).
 */
export function unwrapCodePayload(raw: string | Record<string, unknown> | undefined): UnwrappedCodePayload | null {
  if (!raw)
    return null
  if (isPlainRecord(raw))
    return extractFromRecord(raw, true)

  const trimmed = raw.trim()
  if (!trimmed)
    return null

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (isPlainRecord(parsed)) {
        const hit = extractFromRecord(parsed, true)
        if (hit)
          return hit
      }
    }
    catch {
      const recovered = unwrapTruncatedJsonCode(trimmed)
      if (recovered)
        return recovered
    }
  }

  return { code: raw, extraFields: {}, wasJsonWrapped: false }
}

/** Infers the programming or query language of an unwrapped code string. */
export function detectCodeLanguage(code: string, hint?: string): CodeTraceLanguage {
  const trimmed = code.trim()
  const lowerHint = (hint ?? '').toLowerCase()

  if (STANDALONE_SQL_START_RE.test(trimmed) && !NON_SQL_SCRIPT_MARKERS_RE.test(trimmed))
    return 'sql'
  if (lowerHint === 'sql' && EMBEDDED_SQL_VALID_RE.test(trimmed))
    return 'sql'
  if (lowerHint === 'python' || lowerHint === 'py' || lowerHint === 'python_code')
    return 'python'
  if (lowerHint === 'typescript' || lowerHint === 'ts')
    return 'typescript'
  if (lowerHint === 'javascript' || lowerHint === 'js')
    return 'javascript'
  if (lowerHint === 'bash' || lowerHint === 'sh' || lowerHint === 'shell')
    return 'bash'

  if (/\b(?:await\s+tools|tools\.\w+|tools\[['"]|(?:const|let|var)\s+[\w{[\s,]+\s*=|console\.log\s*\(|fs\.\w+Sync|JSON\.(?:parse|stringify))\b/.test(trimmed) || /=>/.test(trimmed))
    return 'javascript'
  if (/\b(?:import\s+(?:pandas|polars|duckdb|csv|json|sqlite3|snowflake|os|sys|pathlib)|from\s+\w+\s+import|pd\.read_|pl\.read_|\.to_csv\s*\(|\.groupby\s*\(|def\s+\w+\s*\()\b/.test(trimmed))
    return 'python'
  if (/\b(?:psql|snowsql|snow\s+sql|bq\s+query|duckdb|sqlite3|mysql|clickhouse-client|databricks\s+sql|csvgrep|jq|awk)\b/i.test(trimmed))
    return 'bash'
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed)
      return 'json'
    }
    catch {}
  }
  return lowerHint === 'code' ? 'javascript' : 'text'
}

export function dedentCode(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\t/g, '  ')
  const lines = normalized.split('\n')
  while (lines.length > 0 && !lines[0].trim())
    lines.shift()
  while (lines.length > 0 && !lines.at(-1)?.trim())
    lines.pop()
  if (lines.length <= 1)
    return lines[0]?.trim() ?? ''

  // Ignore line 0 when computing common indent if line 0 starts flush after an opening quote/backtick
  const indentCandidates = lines.slice(1).filter(l => l.trim().length > 0)
  const pool = indentCandidates.length > 0 && !/^\s/.test(lines[0]) ? indentCandidates : lines.filter(l => l.trim().length > 0)
  let minIndent = Number.POSITIVE_INFINITY
  for (const line of pool) {
    const spaces = /^ */.exec(line)?.[0].length ?? 0
    if (spaces < minIndent)
      minIndent = spaces
  }
  if (!Number.isFinite(minIndent) || minIndent <= 0)
    return lines.map(l => l.trimEnd()).join('\n')

  return lines
    .map((line, idx) => (idx === 0 && !/^\s/.test(line) ? line.trimEnd() : line.slice(Math.min(minIndent, /^ */.exec(line)?.[0].length ?? 0)).trimEnd()))
    .join('\n')
}

function advanceQuotedLiteral(src: string, start: number, quote: string): number {
  let i = start + 1
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (src[i] === quote)
      return i + 1
    i++
  }
  return src.length
}

function advanceTemplateLiteral(src: string, start: number): number {
  let i = start + 1
  let exprDepth = 0
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (exprDepth === 0 && src[i] === '`')
      return i + 1
    if (src[i] === '$' && src[i + 1] === '{') {
      exprDepth++
      i += 2
      continue
    }
    if (exprDepth > 0 && src[i] === '{')
      exprDepth++
    else if (exprDepth > 0 && src[i] === '}')
      exprDepth--
    i++
  }
  return src.length
}

function prettyPrintJsCode(code: string): string {
  const dedented = dedentCode(code)
  const lines = dedented.split('\n')
  const needsPretty = (lines.length <= 2 && dedented.length > 95 && /[;{}]/.test(dedented))
    || lines.some(l => l.length > 140 && /;\s*(?:const|let|var|await|for|if|return|fs\.|console\.)/.test(l))
  if (!needsPretty)
    return collapseBlankLines(dedented)

  let out = ''
  let indent = 0
  let parenDepth = 0
  let i = 0
  const pad = () => '  '.repeat(Math.max(0, indent))

  while (i < dedented.length) {
    const ch = dedented[i]
    if (ch === '\'' || ch === '"') {
      const end = advanceQuotedLiteral(dedented, i, ch)
      out += dedented.slice(i, end)
      i = end
      continue
    }
    if (ch === '`') {
      const end = advanceTemplateLiteral(dedented, i)
      out += dedented.slice(i, end)
      i = end
      continue
    }
    if (ch === '/' && dedented[i + 1] === '/') {
      const nl = dedented.indexOf('\n', i + 2)
      const end = nl >= 0 ? nl : dedented.length
      out += dedented.slice(i, end)
      i = end
      continue
    }
    if (ch === '(' || ch === '[')
      parenDepth++
    else if (ch === ')' || ch === ']')
      parenDepth = Math.max(0, parenDepth - 1)

    if (ch === ';' && parenDepth === 0) {
      out += ';\n'
      i++
      while (i < dedented.length && (dedented[i] === ' ' || dedented[i] === '\t' || dedented[i] === '\n'))
        i++
      if (i < dedented.length && dedented[i] !== '}')
        out += pad()
      continue
    }
    if (ch === '{') {
      const closeIdx = findMatchingBrace(dedented, i)
      const isCompactObj = closeIdx > i && closeIdx - i <= 68 && !dedented.slice(i + 1, closeIdx).includes(';')
      if (isCompactObj) {
        out += dedented.slice(i, closeIdx + 1)
        i = closeIdx + 1
        continue
      }
      indent++
      out += `{\n${pad()}`
      i++
      while (i < dedented.length && (dedented[i] === ' ' || dedented[i] === '\t' || dedented[i] === '\n'))
        i++
      continue
    }
    if (ch === '}') {
      indent = Math.max(0, indent - 1)
      out = out.replace(/[ \t]+$/, '')
      if (!out.endsWith('\n'))
        out += '\n'
      out += `${pad()}}`
      i++
      if (dedented[i] === ',' || dedented[i] === ')' || dedented[i] === ';')
        continue
      while (i < dedented.length && (dedented[i] === ' ' || dedented[i] === '\t'))
        i++
      if (i < dedented.length && dedented[i] !== '\n')
        out += `\n${pad()}`
      continue
    }
    out += ch
    i++
  }
  return collapseBlankLines(out.trim())
}

function findMatchingBrace(src: string, openIdx: number): number {
  let depth = 0
  let i = openIdx
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\'' || ch === '"') {
      i = advanceQuotedLiteral(src, i, ch)
      continue
    }
    if (ch === '`') {
      i = advanceTemplateLiteral(src, i)
      continue
    }
    if (ch === '{') {
      depth++
    }
    else if (ch === '}') {
      depth--
      if (depth === 0)
        return i
    }
    i++
  }
  return -1
}

function prettyPrintPythonCode(code: string): string {
  const dedented = dedentCode(code)
  const formattedLines: string[] = []
  for (const line of dedented.split('\n')) {
    const lead = /^ */.exec(line)?.[0] ?? ''
    const parts = splitStatementsOutsideQuotes(line.trim())
    for (const p of parts) {
      if (p)
        formattedLines.push(`${lead}${p}`)
    }
    if (parts.length === 0)
      formattedLines.push('')
  }
  return collapseBlankLines(formattedLines.join('\n'))
}

function splitStatementsOutsideQuotes(line: string): string[] {
  if (!line)
    return []
  const parts: string[] = []
  let start = 0
  let parenDepth = 0
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === '#')
      break
    if (ch === '\'' || ch === '"') {
      i = advanceQuotedLiteral(line, i, ch)
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      parenDepth++
    }
    else if (ch === ')' || ch === ']' || ch === '}') {
      parenDepth = Math.max(0, parenDepth - 1)
    }
    else if (ch === ';' && parenDepth === 0) {
      parts.push(line.slice(start, i).trim())
      start = i + 1
    }
    i++
  }
  const tail = line.slice(start).trim()
  if (tail)
    parts.push(tail)
  return parts
}

function collapseBlankLines(text: string): string {
  return text
    .split('\n')
    .map(l => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Unwraps any `{ code: "..." }` JSON wrapper and formats the code cleanly for spacious display
 * in the Studio SQL/Code Pane.
 */
export function formatCodeForDisplay(raw: string, language?: string): string {
  const unwrapped = unwrapCodePayload(raw)
  if (!unwrapped)
    return ''
  const lang = detectCodeLanguage(unwrapped.code, language ?? unwrapped.wrapperKey)
  if (lang === 'javascript' || lang === 'typescript')
    return prettyPrintJsCode(unwrapped.code)
  if (lang === 'python')
    return prettyPrintPythonCode(unwrapped.code)
  if (lang === 'json') {
    try {
      return JSON.stringify(JSON.parse(unwrapped.code), null, 2)
    }
    catch {
      return dedentCode(unwrapped.code)
    }
  }
  return collapseBlankLines(dedentCode(unwrapped.code))
}

interface JsToken {
  kind: 'ident' | 'string' | 'punct'
  value: string
}

function unescapeJsString(rawInner: string): string {
  let out = ''
  let i = 0
  while (i < rawInner.length) {
    if (rawInner[i] !== '\\') {
      out += rawInner[i]
      i++
      continue
    }
    const next = rawInner[i + 1]
    if (next === undefined)
      break
    if (next === 'n')
      out += '\n'
    else if (next === 'r')
      out += '\r'
    else if (next === 't')
      out += '\t'
    else if (next === '\n')
      out += ''
    else
      out += next
    i += 2
  }
  return out
}

function resolveTemplateContent(rawInner: string, vars: Map<string, string>): string {
  return rawInner
    .replace(/\\`/g, '`')
    .replace(/\\\$/g, '$')
    .replace(/\$\{\s*([a-z_$][\w$]*)\s*\}/gi, (_full, name: string) => vars.get(name) ?? name)
}

function tokenizeJsLight(src: string): JsToken[] {
  const tokens: JsToken[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2)
      i = nl >= 0 ? nl + 1 : src.length
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end >= 0 ? end + 2 : src.length
      continue
    }
    if (ch === '\'' || ch === '"') {
      const end = advanceQuotedLiteral(src, i, ch)
      tokens.push({ kind: 'string', value: unescapeJsString(src.slice(i + 1, Math.max(i + 1, end - 1))) })
      i = end
      continue
    }
    if (ch === '`') {
      const end = advanceTemplateLiteral(src, i)
      tokens.push({ kind: 'string', value: `__TPL__${src.slice(i + 1, Math.max(i + 1, end - 1))}` })
      i = end
      continue
    }
    if (/[a-z_$]/i.test(ch)) {
      let end = i + 1
      while (end < src.length && /[\w$]/.test(src[end]))
        end++
      tokens.push({ kind: 'ident', value: src.slice(i, end) })
      i = end
      continue
    }
    tokens.push({ kind: 'punct', value: ch })
    i++
  }
  return tokens
}

function resolveTokenString(tok: JsToken | undefined, vars: Map<string, string>): string | undefined {
  if (!tok)
    return undefined
  if (tok.kind === 'string') {
    return tok.value.startsWith('__TPL__')
      ? resolveTemplateContent(tok.value.slice(7), vars)
      : tok.value
  }
  if (tok.kind === 'ident')
    return vars.get(tok.value)
  return undefined
}

function tryReadArrayJoin(tokens: JsToken[], openBracketIdx: number, vars: Map<string, string>): { value: string, nextIdx: number } | null {
  const parts: string[] = []
  let idx = openBracketIdx + 1
  while (idx < tokens.length && !(tokens[idx].kind === 'punct' && tokens[idx].value === ']')) {
    if (tokens[idx].kind === 'punct' && tokens[idx].value === ',') {
      idx++
      continue
    }
    const piece = resolveTokenString(tokens[idx], vars)
    if (piece !== undefined)
      parts.push(piece)
    idx++
  }
  if (
    tokens[idx]?.value === ']'
    && tokens[idx + 1]?.value === '.'
    && tokens[idx + 2]?.value === 'join'
    && tokens[idx + 3]?.value === '('
  ) {
    const sep = resolveTokenString(tokens[idx + 4], vars) ?? '\n'
    return { value: parts.join(sep), nextIdx: idx + 6 }
  }
  return null
}

function readStringExpression(tokens: JsToken[], startIdx: number, vars: Map<string, string>): { value: string, nextIdx: number } | null {
  const first = tokens[startIdx]
  if (!first)
    return null
  if (first.kind === 'punct' && first.value === '[') {
    const joined = tryReadArrayJoin(tokens, startIdx, vars)
    if (joined)
      return joined
  }
  const initial = resolveTokenString(first, vars)
  if (initial === undefined)
    return null
  let acc = initial
  let idx = startIdx + 1
  while (tokens[idx]?.kind === 'punct' && tokens[idx]?.value === '+') {
    const piece = resolveTokenString(tokens[idx + 1], vars)
    if (piece === undefined)
      break
    acc += piece
    idx += 2
  }
  return { value: acc, nextIdx: idx }
}

function collectJsVariables(tokens: JsToken[]): Map<string, string> {
  const vars = new Map<string, string>()
  for (let i = 0; i < tokens.length - 3; i++) {
    const kw = tokens[i]
    const name = tokens[i + 1]
    const eq = tokens[i + 2]
    if (kw.kind !== 'ident' || (kw.value !== 'const' && kw.value !== 'let' && kw.value !== 'var'))
      continue
    if (name.kind !== 'ident' || eq.kind !== 'punct' || eq.value !== '=')
      continue
    const expr = readStringExpression(tokens, i + 3, vars)
    if (expr)
      vars.set(name.value, expr.value)
  }
  return vars
}

function unquoteShellArg(lit: string): string {
  if (lit.startsWith('\'') && lit.endsWith('\''))
    return lit.slice(1, -1)
  if (lit.startsWith('"') && lit.endsWith('"'))
    return lit.slice(1, -1).replace(/\\(["$`\\])/g, '$1')
  return lit
}

function extractRedirectedFile(cmd: string): string | undefined {
  const m = /(?:>|(?:-o|--output(?:-file)?)\s*=?\s*|output_file\s*=\s*|\.output\s+)(?:'([^']+\.(?:csv|tsv|parquet|jsonl|json))'|"([^"]+\.(?:csv|tsv|parquet|jsonl|json))"|([\w./~-]+\.(?:csv|tsv|parquet|jsonl|json))\b)/i.exec(cmd)
  return (m?.[1] ?? m?.[2] ?? m?.[3])?.trim()
}

function extractCliSqlQueries(cmd: string): ExtractedEmbeddedSql[] {
  const outFile = extractRedirectedFile(cmd)
  const queries: string[] = []

  const flagRe = /(?:^|\s)(?:-[cqe]|--query|--sql)(?:=|\s+)('[^']*'|"(?:[^"\\]|\\.)*")/gi
  for (const m of cmd.matchAll(flagRe)) {
    const q = unquoteShellArg(m[1]).trim()
    if (q && EMBEDDED_SQL_VALID_RE.test(q))
      queries.push(q)
  }

  const heredoc = /<<-?\s*['"]?([A-Z_]\w*)['"]?\s*\n([\s\S]*?)\n\s*\1(?:\s|$)/i.exec(cmd)?.[2]?.trim()
  if (heredoc && EMBEDDED_SQL_VALID_RE.test(heredoc))
    queries.push(heredoc)

  if (queries.length === 0) {
    for (const m of cmd.matchAll(/('[^']*'|"(?:[^"\\]|\\.)*")/g)) {
      const candidate = unquoteShellArg(m[1]).trim()
      if (ANALYTICAL_SQL_RE.test(candidate))
        queries.push(candidate)
    }
  }

  return queries.map((raw, idx) => ({
    sql: raw.split('\n').filter(l => !/^\s*\.(?:headers|mode|output|separator|width|timer)\b/i.test(l)).join('\n').trim(),
    toolHint: cmd,
    ...(idx === queries.length - 1 && outFile ? { outputFile: outFile } : {}),
  })).filter(q => Boolean(q.sql))
}

function readCallTargetBeforeParen(tokens: JsToken[], parenIdx: number): string {
  // Matches `tools.foo(` or `tools["foo"](` or `foo(`
  if (
    parenIdx >= 4
    && tokens[parenIdx - 4]?.value === 'tools'
    && tokens[parenIdx - 3]?.value === '['
    && tokens[parenIdx - 2]?.kind === 'string'
    && tokens[parenIdx - 1]?.value === ']'
  ) {
    return tokens[parenIdx - 2].value
  }
  if (parenIdx >= 3 && tokens[parenIdx - 3]?.value === 'tools' && tokens[parenIdx - 2]?.value === '.')
    return tokens[parenIdx - 1]?.value ?? 'tool'
  if (parenIdx >= 3 && tokens[parenIdx - 2]?.value === '.')
    return `${tokens[parenIdx - 3]?.value ?? ''}.${tokens[parenIdx - 1]?.value ?? ''}`
  return tokens[parenIdx - 1]?.value ?? 'tool'
}

function extractObjectArgsAtBrace(
  tokens: JsToken[],
  openBraceIdx: number,
  vars: Map<string, string>,
): { props: Record<string, string>, closeIdx: number } {
  const props: Record<string, string> = {}
  let depth = 1
  let i = openBraceIdx + 1
  while (i < tokens.length && depth > 0) {
    const tok = tokens[i]
    if (tok.kind === 'punct' && tok.value === '{') {
      depth++
      i++
      continue
    }
    if (tok.kind === 'punct' && tok.value === '}') {
      depth--
      i++
      continue
    }
    if (depth === 1 && (tok.kind === 'ident' || tok.kind === 'string')) {
      const key = tok.value
      const next = tokens[i + 1]
      // Shorthand `{ sql }` or `{ query }`
      if (tok.kind === 'ident' && next?.kind === 'punct' && (next.value === ',' || next.value === '}')) {
        const val = vars.get(key)
        if (val !== undefined)
          props[key] = val
        i++
        continue
      }
      if (next?.kind === 'punct' && next.value === ':') {
        const expr = readStringExpression(tokens, i + 2, vars)
        if (expr) {
          props[key] = expr.value
          i = expr.nextIdx
          continue
        }
        i += 2
        continue
      }
    }
    i++
  }
  return { props, closeIdx: i }
}

function extractJsFilters(code: string): string[] {
  const filters: string[] = []
  const re = /\.filter\(\s*(?:\(\s*([a-z_$][\w$]*)(?:\s*,\s*[\w$]+)?\s*\)|([a-z_$][\w$]*))\s*=>\s*([^\n;]+?)\)/gi
  for (const m of code.matchAll(re)) {
    const param = m[1] ?? m[2] ?? ''
    let body = (m[3] ?? '').trim().replace(/^return\s+/, '').replace(/^[({]+|[)}]+$/g, '').trim()
    if (param) {
      const prefixRe = new RegExp(`\\b${param}\\.`, 'g')
      body = body.replace(prefixRe, '')
    }
    const clean = body.replace(/\s+/g, ' ').slice(0, 92)
    if (clean && clean !== 'Boolean' && !filters.includes(clean))
      filters.push(clean)
  }
  return filters.slice(0, 6)
}

function extractJsFileOps(tokens: JsToken[], vars: Map<string, string>): { readFiles: string[], writeFiles: string[] } {
  const readFiles: string[] = []
  const writeFiles: string[] = []
  const addUnique = (arr: string[], p: string | undefined) => {
    const clean = p?.trim()
    if (clean && DATA_EXT_RE.test(clean) && !arr.includes(clean))
      arr.push(clean)
  }

  for (let i = 1; i < tokens.length - 2; i++) {
    if (tokens[i].kind !== 'punct' || tokens[i].value !== '(')
      continue
    const fn = readCallTargetBeforeParen(tokens, i).toLowerCase()
    const firstArg = resolveTokenString(tokens[i + 1], vars)
    if (/writefile|appendfile|createwritestream|to_csv|write_csv/.test(fn)) {
      addUnique(writeFiles, firstArg)
    }
    else if (/copyfile/.test(fn)) {
      addUnique(readFiles, firstArg)
      const secondArg = tokens[i + 2]?.value === ',' ? resolveTokenString(tokens[i + 3], vars) : undefined
      addUnique(writeFiles, secondArg)
    }
    else if (/readfile|createreadstream|read_csv/.test(fn)) {
      addUnique(readFiles, firstArg)
    }
  }
  return { readFiles, writeFiles }
}

function analyzeJsWorkup(code: string, defaultToolHint: string, fallbackOutputFile?: string): Omit<ExtractedCodeWorkup, 'code' | 'formattedCode' | 'language' | 'wasJsonWrapped'> {
  const tokens = tokenizeJsLight(code)
  const vars = collectJsVariables(tokens)
  const sqlQueries: ExtractedEmbeddedSql[] = []
  const seenSql = new Set<string>()
  const { readFiles, writeFiles } = extractJsFileOps(tokens, vars)
  const filters = extractJsFilters(code)

  const pushSql = (sql: string, toolHint: string, outputFile?: string) => {
    const trimmed = sql.trim()
    const sig = trimmed.replace(/\s+/g, ' ').toLowerCase()
    if (!trimmed || !EMBEDDED_SQL_VALID_RE.test(trimmed) || seenSql.has(sig))
      return
    seenSql.add(sig)
    sqlQueries.push({ sql: trimmed, toolHint, ...(outputFile ? { outputFile } : {}) })
  }

  for (let i = 1; i < tokens.length - 1; i++) {
    if (tokens[i].kind !== 'punct' || tokens[i].value !== '(')
      continue
    const target = readCallTargetBeforeParen(tokens, i)
    if (target.toLowerCase().includes('tinypivot'))
      continue

    const next = tokens[i + 1]
    if (next?.kind === 'punct' && next.value === '{') {
      const { props } = extractObjectArgsAtBrace(tokens, i + 1, vars)
      const callOutFile = OUTPUT_PATH_KEYS.map(k => props[k]).find(p => p && DATA_EXT_RE.test(p))
      if (callOutFile && !writeFiles.includes(callOutFile))
        writeFiles.push(callOutFile)

      for (const key of SQL_FIELD_KEYS) {
        if (props[key])
          pushSql(props[key], target, callOutFile)
      }
      const cmd = props.command ?? props.cmd
      if (cmd) {
        const cliQueries = extractCliSqlQueries(cmd)
        for (const cliQ of cliQueries)
          pushSql(cliQ.sql, cliQ.toolHint, cliQ.outputFile ?? callOutFile)
        if (cliQueries.length === 0 && /\bpython3?\b/.test(cmd)) {
          const inlinePy = /\bpython3?\s+(?:-\w+\s+)*-c\s+('[^']*'|"(?:[^"\\]|\\.)*")/s.exec(cmd)
          const heredocPy = /<<-?\s*['"]?([A-Z_]\w*)['"]?\s*\n([\s\S]*?)\n\s*\1(?:\s|$)/i.exec(cmd)?.[2]
          const pySrc = (inlinePy ? unquoteShellArg(inlinePy[1]) : undefined) ?? heredocPy
          if (pySrc) {
            const pyRes = extractPythonWorkup(pySrc, 'python3', callOutFile)
            for (const pyQ of pyRes.sqlQueries)
              pushSql(pyQ.sql, pyQ.toolHint, pyQ.outputFile ?? callOutFile)
            for (const rf of pyRes.readFiles) {
              if (!readFiles.includes(rf))
                readFiles.push(rf)
            }
            for (const wf of pyRes.writeFiles) {
              if (!writeFiles.includes(wf))
                writeFiles.push(wf)
            }
            for (const flt of pyRes.filters) {
              if (!filters.includes(flt))
                filters.push(flt)
            }
          }
        }
      }
      continue
    }

    // Positional SQL argument: `db.query(sql)` or `conn.execute("SELECT ...")`
    const argStr = resolveTokenString(next, vars)
    if (argStr && ANALYTICAL_SQL_RE.test(argStr))
      pushSql(argStr, target)
  }

  // Fallback: standalone analytical SQL variable or template literal in the script
  if (sqlQueries.length === 0) {
    for (const tok of tokens) {
      const str = tok.kind === 'string' ? resolveTokenString(tok, vars) : undefined
      if (str && ANALYTICAL_SQL_RE.test(str))
        pushSql(str, defaultToolHint)
    }
  }

  const finalWrite = writeFiles.at(-1) ?? fallbackOutputFile
  if (finalWrite && sqlQueries.length > 0 && filters.length === 0) {
    const last = sqlQueries.at(-1)!
    if (!last.outputFile)
      last.outputFile = finalWrite
  }

  const hasPostSqlTransform = filters.length > 0
    || /\.(?:reduce|flatMap)\s*\(|\bnew\s+Map\s*\(|\bObject\.entries\s*\(/.test(code)
    || (sqlQueries.length > 1 && writeFiles.length > 0)
  const hasNonSqlDataLogic = sqlQueries.length === 0
    || hasPostSqlTransform
    || writeFiles.length > 0
    || readFiles.length > 0

  return { sqlQueries, readFiles, writeFiles, filters, hasPostSqlTransform, hasNonSqlDataLogic }
}

function extractPythonWorkup(code: string, defaultToolHint: string, fallbackOutputFile?: string): Omit<ExtractedCodeWorkup, 'code' | 'formattedCode' | 'language' | 'wasJsonWrapped'> {
  const readFiles: string[] = []
  const writeFiles: string[] = []
  const sqlQueries: ExtractedEmbeddedSql[] = []
  const seenSql = new Set<string>()
  const filters: string[] = []

  for (const m of code.matchAll(/\b(?:read_csv|read_parquet|read_excel|read_json|read_table|scan_csv|scan_parquet)\(\s*r?['"]([^'"]+)['"]/gi))
    readFiles.push(m[1])
  for (const m of code.matchAll(/\b(?:to_csv|to_parquet|to_json|to_excel|write_csv|write_parquet)\(\s*r?['"]([^'"]+)['"]/gi))
    writeFiles.push(m[1])

  const pyVars = new Map<string, string>()
  for (const m of code.matchAll(/\b([a-z_]\w*)\s*=\s*f?(?:"""([\s\S]*?)"""|'''([\s\S]*?)'''|"([^"\n]+)"|'([^'\n]+)')/gi)) {
    const val = (m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim()
    if (val)
      pyVars.set(m[1], val)
  }

  const pushSql = (raw: string) => {
    const trimmed = raw.trim()
    const sig = trimmed.replace(/\s+/g, ' ').toLowerCase()
    if (trimmed && (ANALYTICAL_SQL_RE.test(trimmed) || EMBEDDED_SQL_VALID_RE.test(trimmed)) && !seenSql.has(sig)) {
      seenSql.add(sig)
      sqlQueries.push({ sql: trimmed, toolHint: `${defaultToolHint} ${code.slice(0, 240)}` })
    }
  }

  for (const m of code.matchAll(/"""([\s\S]*?)"""|'''([\s\S]*?)'''/g)) {
    const body = (m[1] ?? m[2] ?? '').trim()
    if (ANALYTICAL_SQL_RE.test(body))
      pushSql(body)
  }
  for (const m of code.matchAll(/\.(?:sql|execute|read_sql(?:_query)?)\(\s*(?:f?"""([\s\S]*?)"""|f?'''([\s\S]*?)'''|f?"([^"]+)"|f?'([^']+)'|([a-z_]\w*))/gi)) {
    const body = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? (m[5] ? pyVars.get(m[5]) : '') ?? '').trim()
    if (body)
      pushSql(body)
  }

  for (const m of code.matchAll(/\.(?:query|filter)\(\s*(?:['"]([^'"]+)['"]|([^\n)]+))\)/gi)) {
    const clean = (m[1] ?? m[2] ?? '').replace(/\s+/g, ' ').trim().slice(0, 92)
    if (clean && !filters.includes(clean))
      filters.push(clean)
  }
  for (const m of code.matchAll(/\b[a-z_]\w*\[\s*((?:[^\n\]]|\[['"][^'"\]]+['"]\])*(?:==|!=|>=|<=|[><~]|\.isin\(|\.notna\(|\.isna\(|\.str\.)(?:[^\n\]]|\[['"][^'"\]]+['"]\])*)\]/gi)) {
    for (const part of m[1].split(/\s*&\s*/)) {
      const clean = part
        .replace(/^\(+|\)+$/g, '')
        .replace(/\b[a-z_]\w*\[['"]([^'"]+)['"]\]/gi, '$1')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 92)
      if (clean && !filters.includes(clean))
        filters.push(clean)
    }
  }

  const finalWrite = writeFiles.at(-1) ?? fallbackOutputFile
  if (finalWrite && sqlQueries.length > 0 && filters.length === 0)
    sqlQueries.at(-1)!.outputFile = finalWrite

  const hasPyTransform = filters.length > 0 || /\.(?:groupby|merge|pivot_table|assign)\s*\(/.test(code)
  return {
    sqlQueries,
    readFiles: [...new Set(readFiles)],
    writeFiles: [...new Set(writeFiles)],
    filters: filters.slice(0, 6),
    hasPostSqlTransform: hasPyTransform,
    hasNonSqlDataLogic: sqlQueries.length === 0 || hasPyTransform || writeFiles.length > 0 || readFiles.length > 0,
  }
}

function extractBashWorkup(code: string, fallbackOutputFile?: string): Omit<ExtractedCodeWorkup, 'code' | 'formattedCode' | 'language' | 'wasJsonWrapped'> {
  const sqlQueries = extractCliSqlQueries(code)
  const outFile = extractRedirectedFile(code) ?? fallbackOutputFile
  const allFiles: string[] = []
  for (const m of code.matchAll(DATA_PATH_IN_TEXT_RE)) {
    const p = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (p && !allFiles.includes(p))
      allFiles.push(p)
  }
  const readFiles = allFiles.filter(f => f !== outFile)
  const writeFiles = outFile ? [outFile] : []
  if (outFile && sqlQueries.length > 0 && !sqlQueries.at(-1)!.outputFile)
    sqlQueries.at(-1)!.outputFile = outFile

  return {
    sqlQueries,
    readFiles,
    writeFiles,
    filters: [],
    hasPostSqlTransform: false,
    hasNonSqlDataLogic: sqlQueries.length === 0,
  }
}

/**
 * Parses a raw tool input or `{ code: "..." }` string to extract:
 * - Unwrapped, clean formatted code (`formattedCode`)
 * - All embedded SQL queries (`sqlQueries`, across `codemode` JS/TS, Python, Shell CLIs, or raw SQL)
 * - Data files read/written and post-SQL row filters.
 */
export function extractCodeWorkup(
  raw: string | Record<string, unknown> | undefined,
  options: { toolHint?: string, languageHint?: string, fallbackOutputFile?: string } = {},
): ExtractedCodeWorkup | null {
  const unwrapped = unwrapCodePayload(raw)
  if (!unwrapped || !unwrapped.code.trim())
    return null

  const extraLang = typeof unwrapped.extraFields.language === 'string' ? unwrapped.extraFields.language : undefined
  const language = detectCodeLanguage(unwrapped.code, options.languageHint ?? extraLang ?? unwrapped.wrapperKey)
  const formattedCode = formatCodeForDisplay(unwrapped.code, language)
  const toolHint = options.toolHint ?? 'sql'
  const extraOutFile = OUTPUT_PATH_KEYS
    .map(k => (typeof unwrapped.extraFields[k] === 'string' ? String(unwrapped.extraFields[k]).trim() : ''))
    .find(p => DATA_EXT_RE.test(p))
  const fallbackOut = extraOutFile || options.fallbackOutputFile

  if (language === 'sql') {
    return {
      code: unwrapped.code.trim(),
      formattedCode,
      language,
      wasJsonWrapped: unwrapped.wasJsonWrapped,
      sqlQueries: [{
        sql: unwrapped.code.trim(),
        toolHint,
        ...(fallbackOut ? { outputFile: fallbackOut } : {}),
      }],
      readFiles: [],
      writeFiles: fallbackOut ? [fallbackOut] : [],
      filters: [],
      hasPostSqlTransform: false,
      hasNonSqlDataLogic: false,
    }
  }

  if (language === 'javascript' || language === 'typescript') {
    const js = analyzeJsWorkup(unwrapped.code, toolHint, fallbackOut)
    return {
      code: unwrapped.code,
      formattedCode,
      language,
      wasJsonWrapped: unwrapped.wasJsonWrapped,
      ...js,
    }
  }

  if (language === 'python') {
    const py = extractPythonWorkup(unwrapped.code, toolHint, fallbackOut)
    return {
      code: unwrapped.code,
      formattedCode,
      language,
      wasJsonWrapped: unwrapped.wasJsonWrapped,
      ...py,
    }
  }

  if (language === 'bash') {
    const sh = extractBashWorkup(unwrapped.code, fallbackOut)
    return {
      code: unwrapped.code,
      formattedCode,
      language,
      wasJsonWrapped: unwrapped.wasJsonWrapped,
      ...sh,
    }
  }

  return {
    code: unwrapped.code,
    formattedCode,
    language,
    wasJsonWrapped: unwrapped.wasJsonWrapped,
    sqlQueries: [],
    readFiles: [],
    writeFiles: fallbackOut ? [fallbackOut] : [],
    filters: [],
    hasPostSqlTransform: false,
    hasNonSqlDataLogic: true,
  }
}
