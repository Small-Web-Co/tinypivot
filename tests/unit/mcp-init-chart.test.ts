import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInitCommand } from '../../packages/mcp/src/init'
import { askForChartFile, findRecentDataFile, parseTypedPath } from '../../packages/mcp/src/init-chart'

describe('init ends with a chart of the user\'s own file', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-init-chart-'))
    vi.stubEnv('HOME', dir)
    vi.stubEnv('USERPROFILE', dir)
    vi.stubEnv('XDG_CONFIG_HOME', path.join(dir, '.config'))
    vi.stubEnv('APPDATA', path.join(dir, 'AppData', 'Roaming'))
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await fs.rm(dir, { recursive: true, force: true })
  })

  const write = async (name: string, ageSeconds = 0) => {
    const filePath = path.join(dir, name)
    await fs.writeFile(filePath, 'region,revenue\nEast,1\n')
    const at = new Date(Date.now() - ageSeconds * 1000)
    await fs.utimes(filePath, at, at)
    return filePath
  }

  it('offers the newest data file and skips config, hidden and lock files', async () => {
    expect(await findRecentDataFile(dir)).toBeNull()
    await write('old.csv', 600)
    const newest = await write('new.xlsx', 60)
    await write('package.json')
    await write('.hidden.csv')
    await write('~$new.xlsx')
    expect(await findRecentDataFile(dir)).toBe(newest)
    expect(await findRecentDataFile(path.join(dir, 'missing'))).toBeNull()
  })

  it('reads paths the way terminals write them', () => {
    const at = (raw: string, platform: NodeJS.Platform = 'darwin') => parseTypedPath(raw, '/work', '/home/me', platform)
    expect(at('sales.csv')).toBe(path.resolve('/work/sales.csv'))
    expect(at(' /data/my\\ sales\\ \\(1\\).csv ')).toBe(path.resolve('/data/my sales (1).csv'))
    expect(at('\'/data/my sales.csv\'')).toBe(path.resolve('/data/my sales.csv'))
    expect(at('~/sales.csv')).toBe(path.resolve('/home/me/sales.csv'))
  })

  it('takes Enter for the offered file, n to skip, and asks again after a bad path', async () => {
    const file = await write('orders.csv')
    expect(await askForChartFile(async () => '', dir)).toBe(file)
    expect(await askForChartFile(async () => 'n', dir)).toBeNull()

    const answers = ['nope.csv', 'orders.parquet', 'orders.csv']
    expect(await askForChartFile(async () => answers.shift()!, dir)).toBe(file)
    // After a bad path, Enter means skip, not "use the first offer after all".
    const thenSkip = ['nope.csv', '']
    expect(await askForChartFile(async () => thenSkip.shift()!, dir)).toBeNull()
  })

  it('charts the chosen file last, and a file that fails does not fail the install', async () => {
    const file = await write('orders.csv')
    const chartFile = vi.fn(async () => {})
    const deps = { isInteractive: () => true, promptLine: async () => file, chartFile }
    expect((await runInitCommand(['--targets=cursor', '--no-rules', '--no-email'], deps))?.ok).toBe(true)
    expect(chartFile).toHaveBeenCalledWith(file, { licenseKey: undefined, theme: undefined })

    chartFile.mockRejectedValueOnce(new Error('the file has no rows.'))
    expect(await runInitCommand(['--targets=cursor', '--no-rules', '--no-email'], deps)).toMatchObject({ ok: true, exitCode: 0 })
  })

  it('never asks in scripted runs', async () => {
    const chartFile = vi.fn(async () => {})
    const promptLine = vi.fn(async () => '')
    for (const flag of ['-y', '--json', '--dry-run'])
      await runInitCommand(['--targets=cursor', '--no-rules', flag], { isInteractive: () => true, promptLine, chartFile })
    await runInitCommand(['--targets=cursor', '--no-rules'], { isInteractive: () => false, promptLine, chartFile })
    expect(promptLine).not.toHaveBeenCalled()
    expect(chartFile).not.toHaveBeenCalled()
  })
})
