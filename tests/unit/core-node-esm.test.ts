// @vitest-environment node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const coreDir = path.resolve(__dirname, '../../packages/core')

/** Emits core's sources the way `tsc` does for dist/, into a dir that resolves core's own dependencies. */
function emitCore(outDir: string) {
  const { config: raw } = ts.readConfigFile(path.join(coreDir, 'tsconfig.json'), ts.sys.readFile)
  const config = ts.parseJsonConfigFileContent(raw, ts.sys, coreDir)
  for (const file of config.fileNames) {
    const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: config.options, fileName: file }).outputText
    const out = path.join(outDir, path.relative(path.join(coreDir, 'src'), file)).replace(/\.ts$/, '.js')
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, js)
  }
  fs.writeFileSync(path.join(outDir, 'package.json'), '{"type":"module"}')
  fs.symlinkSync(path.join(coreDir, 'node_modules'), path.join(outDir, 'node_modules'), 'dir')
}

/** Loads a module with Node's own ESM loader; Vitest's resolver would accept specifiers Node rejects. */
function nodeImport(file: string, expr: string) {
  const script = `const m = await import(${JSON.stringify(pathToFileURL(file).href)}); console.log(JSON.stringify(${expr}))`
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
}

describe('core under Node\'s ESM loader', () => {
  let outDir: string

  beforeAll(() => {
    outDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-core-esm-')))
    emitCore(outDir)
  })

  afterAll(() => {
    fs.rmSync(outDir, { recursive: true, force: true })
  })

  it('loads the package entry, as @smallwebco/tinypivot-react does at runtime', () => {
    expect(nodeImport(path.join(outDir, 'index.js'), '[typeof m.computePivotResult, typeof m.formatCellValue]')).toEqual(['function', 'function'])
  })

  it('loads the ./d3 subpath entry', () => {
    expect(nodeImport(path.join(outDir, 'd3', 'index.js'), 'Object.keys(m).length > 0')).toBe(true)
  })
})
