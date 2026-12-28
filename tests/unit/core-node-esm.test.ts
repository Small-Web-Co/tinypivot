// @vitest-environment node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const coreDir = path.resolve(__dirname, '../../packages/core')

/** Emit packages/core with tsc's real program pipeline so Node tests both relative ESM specifiers and package.json exports. */
function buildTempCorePackage(rootDir: string): string {
  const pkgDir = path.join(rootDir, 'node_modules', '@smallwebco', 'tinypivot-core')
  const distDir = path.join(pkgDir, 'dist')

  const { config: raw } = ts.readConfigFile(path.join(coreDir, 'tsconfig.json'), ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(raw, ts.sys, coreDir)
  const program = ts.createProgram(parsed.fileNames, {
    ...parsed.options,
    outDir: distDir,
    declaration: false,
    declarationMap: false,
    sourceMap: false,
  })
  const emitResult = program.emit()
  const diagnostics = ts.getPreEmitDiagnostics(program).concat(emitResult.diagnostics)
  if (diagnostics.length > 0) {
    const message = ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: f => f,
      getCurrentDirectory: () => coreDir,
      getNewLine: () => '\n',
    })
    throw new Error(`Failed to compile packages/core:\n${message}`)
  }

  fs.copyFileSync(path.join(coreDir, 'package.json'), path.join(pkgDir, 'package.json'))
  fs.symlinkSync(path.join(coreDir, 'node_modules'), path.join(pkgDir, 'node_modules'), 'dir')
  return rootDir
}

function runNode(cwd: string, script: string, isModule = true) {
  const args = isModule ? ['--input-type=module', '-e', script] : ['-e', script]
  const out = execFileSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return JSON.parse(out)
}

describe('@smallwebco/tinypivot-core under Node module loaders', () => {
  let tmpRoot: string

  beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-core-node-')))
    buildTempCorePackage(tmpRoot)
  })

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('loads the root package export via Node ESM', () => {
    const result = runNode(
      tmpRoot,
      'const m = await import("@smallwebco/tinypivot-core"); console.log(JSON.stringify([typeof m.computePivotResult, typeof m.formatCellValue]))',
    )
    expect(result).toEqual(['function', 'function'])
  })

  it('loads the ./d3 subpath export via Node ESM', () => {
    const result = runNode(
      tmpRoot,
      'const m = await import("@smallwebco/tinypivot-core/d3"); console.log(JSON.stringify(typeof m.mountD3Chart))',
    )
    expect(result).toBe('function')
  })

  it('loads the ./echarts subpath export via Node ESM', () => {
    const result = runNode(
      tmpRoot,
      'const m = await import("@smallwebco/tinypivot-core/echarts"); console.log(JSON.stringify(typeof m.mountEChart))',
    )
    expect(result).toBe('function')
  })

  it('resolves the root export via CommonJS require(esm)', () => {
    const result = runNode(
      tmpRoot,
      'const m = require("@smallwebco/tinypivot-core"); console.log(JSON.stringify(typeof m.computePivotResult))',
      false,
    )
    expect(result).toBe('function')
  })
})
