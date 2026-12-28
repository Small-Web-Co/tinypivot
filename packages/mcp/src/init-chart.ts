import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The end of `init`: a chart of the user's own file, before they have restarted their agent.
 * Installing used to stop at a config file, so plenty of installs never saw TinyPivot draw anything.
 */

/** File types the Studio reads directly. Parquet needs DuckDB, which only an agent's `query` call uses. */
const CHARTABLE_EXTENSIONS = new Set(['.csv', '.tsv', '.xlsx', '.json', '.jsonl', '.ndjson'])
/** Types worth offering unprompted: a stray .json is usually config, not data. */
const OFFERED_EXTENSIONS = new Set(['.csv', '.tsv', '.xlsx', '.jsonl', '.ndjson'])
const MAX_OFFERED_BYTES = 50 * 1024 * 1024
const MAX_ATTEMPTS = 3

export type PromptLine = (question: string) => Promise<string | null>

/** The most recently changed data file in `dir`, if there is one. Looks at that folder only. */
export async function findRecentDataFile(dir: string): Promise<string | null> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    const candidates = await Promise.all(entries
      .filter(entry => entry.isFile() && !entry.name.startsWith('.') && !entry.name.startsWith('~$') && OFFERED_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      .map(async (entry) => {
        const filePath = path.join(dir, entry.name)
        const stat = await fs.stat(filePath)
        return { filePath, size: stat.size, mtimeMs: stat.mtimeMs }
      }))
    return candidates
      .filter(file => file.size > 0 && file.size <= MAX_OFFERED_BYTES)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
      ?.filePath ?? null
  }
  catch {
    return null
  }
}

/** Turns what a person types, pastes or drags into a terminal into a path: quotes, `\ ` escapes, `~` and file:// URLs. */
export function parseTypedPath(raw: string, cwd: string, home = os.homedir(), platform: NodeJS.Platform = process.platform): string {
  let value = raw.trim()
  const quoted = /^(['"])(.*)\1$/.exec(value)
  if (quoted)
    value = quoted[2]
  else if (platform !== 'win32')
    value = value.replace(/\\(.)/g, '$1')
  if (value.startsWith('file://')) {
    try {
      return fileURLToPath(value)
    }
    catch {
      return value
    }
  }
  if (value === '~' || value.startsWith('~/'))
    value = path.join(home, value.slice(1))
  return path.resolve(cwd, value)
}

async function whyNotChartable(filePath: string): Promise<string | null> {
  if (!CHARTABLE_EXTENSIONS.has(path.extname(filePath).toLowerCase()))
    return 'That file type can\'t be previewed here. Use a CSV, TSV, Excel (.xlsx), JSON or JSONL file.'
  try {
    return (await fs.stat(filePath)).isFile() ? null : 'That is a folder, not a file.'
  }
  catch {
    return `No file found at ${filePath}`
  }
}

/** Asks which file to chart. Returns null when the user skips. */
export async function askForChartFile(promptLine: PromptLine, cwd = process.cwd()): Promise<string | null> {
  const found = await findRecentDataFile(cwd)
  console.log('\nSee your own data as a chart now (it stays on this machine):')
  let question = found
    ? `  Press Enter for ${path.basename(found)}, type or drag in another file, or n to skip: `
    : '  Type or drag in a CSV, Excel or JSON file, or press Enter to skip: '

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const answer = await promptLine(question)
    if (answer === null || /^(?:n|no|skip|q)$/i.test(answer.trim()))
      return null
    const filePath = answer.trim() ? parseTypedPath(answer, cwd) : attempt === 0 ? found : null
    if (!filePath)
      return null
    const problem = await whyNotChartable(filePath)
    if (!problem)
      return filePath
    console.log(`  ${problem}`)
    question = '  Another file, or press Enter to skip: '
  }
  return null
}
