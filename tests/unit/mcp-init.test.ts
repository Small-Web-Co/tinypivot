import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mintLicenseKey } from '../../api/_lib/license'
import mcpPluginConfig from '../../packages/mcp/.mcp.json'
import { buildNpxLauncher, MCP_NPX_SPEC, runInitCommand, TINYPIVOT_CLAUDE_RULE_BLOCK, TINYPIVOT_PI_RULE_BLOCK } from '../../packages/mcp/src/init'
import { _setMcpLicensePublicKeyForTests } from '../../packages/mcp/src/license'
import { PI_ENTRY_EXTRAS } from '../../packages/mcp/src/pi-extension'
import { bumpMcpVersion, nextVersion } from '../../scripts/bump-mcp-version.mjs'
import { PLUGIN_FILES, syncPluginRepo } from '../../scripts/sync-plugin-repo.mjs'

describe('init writes configs that fetch the newest release', () => {
  let home: string

  // Every location init resolves must land in the throwaway home, on any OS and CI runner.
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-init-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'))
    vi.stubEnv('APPDATA', path.join(home, 'AppData', 'Roaming'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await fs.rm(home, { recursive: true, force: true })
  })

  it('pins the npx spec to the latest dist-tag', () => {
    expect(MCP_NPX_SPEC).toBe('@smallwebco/tinypivot-mcp@latest')
  })

  it('writes the tagged spec for JSON, OpenCode and Codex harnesses', async () => {
    await runInitCommand(['--targets=cursor,opencode,codex', '--no-rules'], { platform: 'darwin' })

    const cursor = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    expect(cursor.mcpServers.tinypivot).toMatchObject({ command: 'npx', args: ['-y', MCP_NPX_SPEC] })

    const openCode = JSON.parse(await fs.readFile(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8'))
    expect(openCode.mcp.tinypivot.command).toEqual(['npx', '-y', MCP_NPX_SPEC])

    const codex = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8')
    expect(codex).toContain(`args = ["-y", "${MCP_NPX_SPEC}"]`)
  })

  it('wraps npx with cmd /c on Windows (win32) so MCP hosts resolve npx.cmd without spawn ENOENT', async () => {
    expect(buildNpxLauncher('win32')).toEqual({ command: 'cmd', args: ['/c', 'npx', '-y', MCP_NPX_SPEC] })
    expect(buildNpxLauncher('linux')).toEqual({ command: 'npx', args: ['-y', MCP_NPX_SPEC] })

    await runInitCommand(['--targets=cursor,claude-desktop,opencode,codex,pi', '--no-rules'], { platform: 'win32' })

    const cursor = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    expect(cursor.mcpServers.tinypivot).toMatchObject({
      command: 'cmd',
      args: ['/c', 'npx', '-y', MCP_NPX_SPEC],
    })

    const claudeDesktop = JSON.parse(await fs.readFile(path.join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'), 'utf8'))
    expect(claudeDesktop.mcpServers.tinypivot).toMatchObject({
      command: 'cmd',
      args: ['/c', 'npx', '-y', MCP_NPX_SPEC],
    })

    const pi = JSON.parse(await fs.readFile(path.join(home, '.pi', 'agent', 'mcp.json'), 'utf8'))
    expect(pi.mcpServers.tinypivot).toMatchObject({
      command: 'cmd',
      args: ['/c', 'npx', '-y', MCP_NPX_SPEC],
    })

    const openCode = JSON.parse(await fs.readFile(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8'))
    expect(openCode.mcp.tinypivot.command).toEqual(['cmd', '/c', 'npx', '-y', MCP_NPX_SPEC])

    const codex = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8')
    expect(codex).toContain('command = "cmd"')
    expect(codex).toContain(`args = ["/c", "npx", "-y", "${MCP_NPX_SPEC}"]`)
  })

  it('installs the OpenCode Studio plugin next to the OpenCode config', async () => {
    const { buildOpenCodePluginSource } = await import('../../packages/mcp/src/opencode-plugin')
    await runInitCommand(['--targets=opencode', '--no-rules'])

    const plugin = await fs.readFile(path.join(home, '.config', 'opencode', 'plugins', 'tinypivot.js'), 'utf8')
    expect(plugin).toBe(buildOpenCodePluginSource())
    // Other harnesses' extensions are left alone.
    await expect(fs.access(path.join(home, '.pi', 'agent', 'extensions', 'tinypivot.ts'))).rejects.toThrow()
  })

  it('wires the Antigravity CLI separately from the Antigravity IDE', async () => {
    await fs.mkdir(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true })

    await runInitCommand(['--no-rules'])

    const cli = JSON.parse(await fs.readFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'))
    expect(cli.mcpServers.tinypivot).toMatchObject({ command: 'npx', args: ['-y', MCP_NPX_SPEC] })
    // The IDE was not detected, so its config is left alone.
    await expect(fs.access(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'))).rejects.toThrow()
  })

  it('upgrades a config written by an older init', async () => {
    const configPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(configPath, JSON.stringify({
      mcpServers: {
        tinypivot: { command: 'npx', args: ['-y', '@smallwebco/tinypivot-mcp'], env: { DATABASE_URL: 'postgres://example' } },
        other: { command: 'node', args: ['other.js'] },
      },
    }))

    await runInitCommand(['--targets=cursor', '--no-rules'])

    const { mcpServers } = JSON.parse(await fs.readFile(configPath, 'utf8'))
    expect(mcpServers.tinypivot.args).toEqual(['-y', MCP_NPX_SPEC])
    expect(mcpServers.tinypivot.env).toEqual({ DATABASE_URL: 'postgres://example' })
    expect(mcpServers.other).toEqual({ command: 'node', args: ['other.js'] })
  })

  it('declares TinyPivot\'s data tools to pi directly, keeping exposure the user chose', async () => {
    const configPath = path.join(home, '.pi', 'agent', 'mcp.json')
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(configPath, JSON.stringify({ mcpServers: { tinypivot: { command: 'npx', args: ['-y', MCP_NPX_SPEC], toolExposure: { query: 'hidden' } } } }))

    await runInitCommand(['--targets=pi', '--no-rules'])

    const { tinypivot } = JSON.parse(await fs.readFile(configPath, 'utf8')).mcpServers
    expect(tinypivot.description).toBe(PI_ENTRY_EXTRAS.description)
    expect(tinypivot.toolExposure).toEqual({ ...PI_ENTRY_EXTRAS.toolExposure, query: 'hidden' })
  })

  it('tells agents to show figures through TinyPivot, not Markdown tables', () => {
    expect(TINYPIVOT_CLAUDE_RULE_BLOCK).toMatch(/ranking.*instead of a Markdown table/)
    expect(TINYPIVOT_PI_RULE_BLOCK).toMatch(/ranking.*instead of a Markdown table/)
  })

  it('supports --json output with real exit codes and actionable errors on invalid flags', async () => {
    const logSpy = vi.mocked(console.log)
    logSpy.mockClear()

    const okSummary = await runInitCommand(['--targets=claude', '--no-rules', '--json'])
    expect(okSummary).toMatchObject({ ok: true, exitCode: 0, configuredCount: 1, errorCount: 0 })
    const parsedOk = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(parsedOk.ok).toBe(true)
    expect(parsedOk.results.some((r: { id: string, status: string }) => r.id === 'claude' && r.status === 'updated')).toBe(true)

    logSpy.mockClear()
    const badTarget = await runInitCommand(['--targets=does-not-exist', '--json'])
    expect(badTarget).toMatchObject({ ok: false, exitCode: 1 })
    const parsedBad = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(parsedBad.ok).toBe(false)
    expect(parsedBad.validTargets).toContain('claude')

    logSpy.mockClear()
    const badTheme = await runInitCommand(['--targets=claude', '--theme=rainbow', '--json'])
    expect(badTheme).toMatchObject({ ok: false, exitCode: 1 })
    const parsedTheme = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(parsedTheme.availableThemes).toContain('code')

    logSpy.mockClear()
    const emptyHome = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-empty-'))
    try {
      vi.stubEnv('HOME', emptyHome)
      vi.stubEnv('XDG_CONFIG_HOME', path.join(emptyHome, '.config'))
      const noneDetected = await runInitCommand(['--no-rules', '--json'])
      expect(noneDetected).toMatchObject({ ok: false, exitCode: 1, configuredCount: 0 })
      expect(noneDetected?.hint).toContain('--all')
    }
    finally {
      await fs.rm(emptyHome, { recursive: true, force: true })
    }
  })
})

describe('plugin manifests for each agent marketplace', () => {
  const read = async (file: string) => JSON.parse(await fs.readFile(path.join(__dirname, '../..', file), 'utf8'))

  it('start the same npx spec in every harness but Claude Code', async () => {
    // Cursor (mcp.json), Antigravity (mcp_config.json), Gemini CLI.
    for (const file of ['packages/mcp/mcp.json', 'packages/mcp/mcp_config.json', 'gemini-extension.json']) {
      const { tinypivot } = (await read(file)).mcpServers
      expect({ file, command: tinypivot.command, args: tinypivot.args }).toEqual({ file, command: 'npx', args: ['-y', MCP_NPX_SPEC] })
    }
  })

  it('carry the MCP package license', async () => {
    const { license } = await read('packages/mcp/package.json')
    for (const file of ['packages/mcp/.claude-plugin/plugin.json', 'packages/mcp/.cursor-plugin/plugin.json', 'packages/mcp/.codex-plugin/plugin.json', 'packages/mcp/plugin.json'])
      expect({ file, license: (await read(file)).license }).toEqual({ file, license })
    expect((await read('.claude-plugin/marketplace.json')).plugins[0].license).toBe(license)
  })

  // Claude's plugin directory rejects an unpinned npx launcher, so the Claude plugin starts the
  // exact release it was listed with; scripts/bump-mcp-version.mjs moves the pin with each release.
  it('pin the Claude Code plugin to the package version', async () => {
    const { version } = await read('packages/mcp/package.json')
    expect(mcpPluginConfig.mcpServers.tinypivot).toMatchObject({ command: 'npx', args: ['-y', `@smallwebco/tinypivot-mcp@${version}`] })
  })

  // The directory only accepts a user option handed over as CLAUDE_PLUGIN_OPTION_<KEY>.
  it('hand the Claude plugin\'s license_key option to the server under the directory\'s name', async () => {
    const plugin = await read('packages/mcp/.claude-plugin/plugin.json')
    expect(plugin.userConfig.license_key).toMatchObject({ type: 'string', sensitive: true })
    expect(mcpPluginConfig.mcpServers.tinypivot.env).toEqual({ CLAUDE_PLUGIN_OPTION_LICENSE_KEY: ['$', '{user_config.license_key}'].join('') })
  })

  it('carry the MCP package version, so a release updates every listing', async () => {
    const { version } = await read('packages/mcp/package.json')
    const versions = {
      'claude plugin': (await read('packages/mcp/.claude-plugin/plugin.json')).version,
      'claude marketplace': (await read('.claude-plugin/marketplace.json')).plugins[0].version,
      'cursor plugin': (await read('packages/mcp/.cursor-plugin/plugin.json')).version,
      'codex plugin': (await read('packages/mcp/.codex-plugin/plugin.json')).version,
      'antigravity plugin': (await read('packages/mcp/plugin.json')).version,
      'gemini extension': (await read('gemini-extension.json')).version,
      'mcp registry': (await read('packages/mcp/server.json')).version,
      'well-known discovery': (await read('demo/public/.well-known/mcp.json')).version,
    }
    expect(versions).toEqual(Object.fromEntries(Object.keys(versions).map(key => [key, version])))
  })

  it('declare the Studio channel on the server the plugin starts', async () => {
    const plugin = await read('packages/mcp/.claude-plugin/plugin.json')
    expect(plugin.channels).toEqual([{ server: 'tinypivot', displayName: 'TinyPivot Studio' }])
    expect(Object.keys(mcpPluginConfig.mcpServers)).toContain(plugin.channels[0].server)
  })
})

describe('bump-mcp-version', () => {
  const repo = path.join(__dirname, '../..')
  const files = [
    'packages/mcp/package.json',
    'packages/mcp/server.json',
    'packages/mcp/.claude-plugin/plugin.json',
    'packages/mcp/.cursor-plugin/plugin.json',
    'packages/mcp/.codex-plugin/plugin.json',
    'packages/mcp/plugin.json',
    'packages/mcp/.mcp.json',
    'demo/public/.well-known/mcp.json',
    'packages/mcp/src/server.ts',
    'packages/mcp/src/telemetry.ts',
    'gemini-extension.json',
    '.claude-plugin/marketplace.json',
  ]
  let root: string

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-bump-'))
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await fs.copyFile(path.join(repo, file), path.join(root, file))
    }
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('computes the next version from a bump type or takes an exact one', () => {
    expect(nextVersion('0.6.0', 'patch')).toBe('0.6.1')
    expect(nextVersion('0.6.3', 'minor')).toBe('0.7.0')
    expect(nextVersion('0.6.3', 'major')).toBe('1.0.0')
    expect(nextVersion('0.6.3', '2.1.0')).toBe('2.1.0')
    expect(() => nextVersion('0.6.3', 'latest')).toThrow()
  })

  it('moves every manifest, the server strings and the Claude plugin pin together', async () => {
    const { version } = JSON.parse(await fs.readFile(path.join(repo, 'packages/mcp/package.json'), 'utf8'))
    expect(bumpMcpVersion(root, '9.8.7')).toBe('9.8.7')
    const read = async (file: string) => fs.readFile(path.join(root, file), 'utf8')
    for (const file of files.filter(f => f.endsWith('.json'))) {
      const original = await fs.readFile(path.join(repo, file), 'utf8')
      expect({ file, text: await read(file) }).toEqual({ file, text: original.replaceAll(version, '9.8.7') })
    }
    expect(JSON.parse(await read('packages/mcp/.mcp.json')).mcpServers.tinypivot.args).toEqual(['-y', '@smallwebco/tinypivot-mcp@9.8.7'])
    expect(await read('packages/mcp/src/server.ts')).toMatch(/name: 'tinypivot',\s*version: '9\.8\.7'/)
    expect(await read('packages/mcp/src/telemetry.ts')).toContain(`const PACKAGE_VERSION = '9.8.7'`)
  })
})

describe('sync-plugin-repo', () => {
  const repo = path.join(__dirname, '../..')
  let target: string

  beforeEach(async () => {
    target = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-plugin-repo-'))
  })

  afterEach(async () => {
    await fs.rm(target, { recursive: true, force: true })
  })

  it('copies every plugin file from packages/mcp unchanged', async () => {
    syncPluginRepo(repo, target)
    for (const file of PLUGIN_FILES) {
      const [copied, source] = await Promise.all([fs.readFile(path.join(target, file)), fs.readFile(path.join(repo, 'packages/mcp', file))])
      expect({ file, same: copied.equals(source) }).toEqual({ file, same: true })
    }
  })

  it('points the marketplaces at the plugin repository root and leaves Gemini out', async () => {
    syncPluginRepo(repo, target)
    const read = async (file: string) => JSON.parse(await fs.readFile(path.join(target, file), 'utf8'))
    expect((await read('.claude-plugin/marketplace.json')).plugins[0].source).toBe('./')
    expect((await read('.agents/plugins/marketplace.json')).plugins[0].source.path).toBe('./')
    await expect(fs.access(path.join(target, 'gemini-extension.json'))).rejects.toThrow()
  })

  it('refuses a target that does not exist', () => {
    expect(() => syncPluginRepo(repo, path.join(target, 'missing'))).toThrow(/No plugin repository checkout/)
  })
})

describe('refreshAgentExtension', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-agentext-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it.each(['pi', 'opencode'] as const)('updates TinyPivot\'s own older %s extension and leaves everything else alone', async (agent) => {
    const { AGENT_EXTENSIONS, refreshAgentExtension } = await import('../../packages/mcp/src/init')
    const file = path.join(dir, 'tinypivot.ts')

    expect(await refreshAgentExtension(agent, file)).toBe('absent')
    await expect(fs.access(file)).rejects.toThrow()

    await fs.writeFile(file, '// Auto-installed by @smallwebco/tinypivot-mcp init — do not edit by hand.\n// an older version\n')
    expect(await refreshAgentExtension(agent, file)).toBe('updated')
    expect(await fs.readFile(file, 'utf8')).toBe(AGENT_EXTENSIONS[agent].build())
    expect(await refreshAgentExtension(agent, file)).toBe('current')

    await fs.writeFile(file, '// my own extension\n')
    expect(await refreshAgentExtension(agent, file)).toBe('custom')
    expect(await fs.readFile(file, 'utf8')).toBe('// my own extension\n')
  })
})

describe('init --license validation and env preservation', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  let home: string

  beforeAll(() => {
    _setMcpLicensePublicKeyForTests(publicKey)
  })

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-init-license-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'))
    vi.stubEnv('APPDATA', path.join(home, 'AppData', 'Roaming'))
    vi.stubEnv('LICENSE_PRIVATE_KEY', privateKey)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await fs.rm(home, { recursive: true, force: true })
  })

  afterAll(() => {
    _setMcpLicensePublicKeyForTests(undefined)
  })

  it('verifies a valid MCP key, confirms Pro activation, and omits the Upgrade to Pro pitch', async () => {
    const key = await mintLicenseKey('MCPP', '20991231', 'pi_lifetime123')
    const logSpy = vi.mocked(console.log)

    const summary = await runInitCommand(['--targets=cursor', `--license=${key}`, '--no-rules'])

    expect(summary).toMatchObject({
      ok: true,
      exitCode: 0,
      license: { status: 'mcp', plan: 'pro', expiry: '20991231' },
    })
    const output = logSpy.mock.calls.map(c => String(c[0])).join('\n')
    expect(output).toContain('License verified: TinyPivot MCP Pro (lifetime)')
    expect(output).toContain('Confirm it worked')
    expect(output).not.toContain('Upgrade to Pro')

    const cursor = JSON.parse(await fs.readFile(path.join(home, '.cursor', 'mcp.json'), 'utf8'))
    expect(cursor.mcpServers.tinypivot.env.TINYPIVOT_LICENSE_KEY).toBe(key)
  })

  it('rejects UI, expired, invalid, and empty --license values without modifying configs', async () => {
    const uiKey = await mintLicenseKey('PRO1', '20991231')
    const expiredKey = await mintLicenseKey('MCPP', '20200101', 'sub_old')

    const uiResult = await runInitCommand(['--targets=cursor', `--license=${uiKey}`, '--no-rules', '--json'])
    expect(uiResult).toMatchObject({ ok: false, exitCode: 1 })
    expect(uiResult?.error).toContain('UI Library key')

    const expiredResult = await runInitCommand(['--targets=cursor', `--license=${expiredKey}`, '--no-rules', '--json'])
    expect(expiredResult).toMatchObject({ ok: false, exitCode: 1 })
    expect(expiredResult?.error).toContain('expired on 2020-01-01')

    const badResult = await runInitCommand(['--targets=cursor', '--license=TP-MCPP-not-a-valid-sig-20991231', '--no-rules', '--json'])
    expect(badResult).toMatchObject({ ok: false, exitCode: 1 })
    expect(badResult?.error).toContain('Invalid TinyPivot MCP license key')

    const emptyResult = await runInitCommand(['--targets=cursor', '--license=', '--no-rules', '--json'])
    expect(emptyResult).toMatchObject({ ok: false, exitCode: 1 })
    expect(emptyResult?.error).toContain('No license key provided')

    await expect(fs.access(path.join(home, '.cursor', 'mcp.json'))).rejects.toThrow()
  })

  it('preserves existing Codex env vars across re-runs and warns when an unmanaged Codex section is skipped', async () => {
    const key = await mintLicenseKey('MCPT', '20280115', 'sub_team123')
    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    await fs.writeFile(
      codexPath,
      [
        '# tinypivot-mcp:start',
        '[mcp_servers.tinypivot]',
        'command = "npx"',
        `args = ["-y", "${MCP_NPX_SPEC}"]`,
        '',
        '[mcp_servers.tinypivot.env]',
        'DATABASE_URL = "postgres://readonly@localhost/db"',
        '# tinypivot-mcp:end',
        '',
      ].join('\n'),
    )

    await runInitCommand(['--targets=codex', `--license=${key}`, '--no-rules'])
    const afterLicense = await fs.readFile(codexPath, 'utf8')
    expect(afterLicense).toContain('DATABASE_URL = "postgres://readonly@localhost/db"')
    expect(afterLicense).toContain(`TINYPIVOT_LICENSE_KEY = "${key}"`)

    // Re-running init without --license preserves the saved key
    await runInitCommand(['--targets=codex', '--theme=paper', '--no-rules'])
    const afterTheme = await fs.readFile(codexPath, 'utf8')
    expect(afterTheme).toContain(`TINYPIVOT_LICENSE_KEY = "${key}"`)
    expect(afterTheme).toContain('TINYPIVOT_THEME = "paper"')

    // Hand-written section without markers reports that the key must be added manually
    await fs.writeFile(codexPath, '[mcp_servers.tinypivot]\ncommand = "npx"\nargs = ["-y", "@smallwebco/tinypivot-mcp@latest"]\n')
    const unmanaged = await runInitCommand(['--targets=codex', `--license=${key}`, '--no-rules', '--json'])
    const codexResult = unmanaged?.results.find(r => r.id === 'codex')
    expect(codexResult?.detail).toContain('add TINYPIVOT_LICENSE_KEY')
  })
})

describe('init optional release-updates email prompt', () => {
  let home: string

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'tinypivot-init-email-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'))
    vi.stubEnv('APPDATA', path.join(home, 'AppData', 'Roaming'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await fs.rm(home, { recursive: true, force: true })
  })

  it('prompts once on interactive TTY, subscribes, persists updatesPrompted (not email), and never re-prompts', async () => {
    const promptLine = vi.fn(async () => 'Dev@Example.COM')
    const subscribe = vi.fn(async () => ({ ok: true, alreadySubscribed: false }))

    const first = await runInitCommand(['--targets=cursor', '--no-rules'], {
      isInteractive: () => true,
      promptLine,
      subscribe,
    })

    expect(first?.ok).toBe(true)
    expect(first?.updates).toEqual({ status: 'subscribed', alreadySubscribed: false })
    expect(promptLine).toHaveBeenCalledOnce()
    expect(subscribe).toHaveBeenCalledWith('dev@example.com', 'free')

    const prefsRaw = await fs.readFile(path.join(home, '.config', 'tinypivot', 'preferences.json'), 'utf8')
    const prefs = JSON.parse(prefsRaw)
    expect(prefs.updatesPrompted).toBe(true)
    expect(prefsRaw).not.toContain('dev@example.com')

    // Second interactive run does not prompt again
    promptLine.mockClear()
    subscribe.mockClear()
    const second = await runInitCommand(['--targets=cursor', '--no-rules'], {
      isInteractive: () => true,
      promptLine,
      subscribe,
    })
    expect(second?.updates).toBeUndefined()
    expect(promptLine).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('skips cleanly on empty Enter and allows one retry on invalid input', async () => {
    const promptSkip = vi.fn(async () => '')
    const subscribe = vi.fn(async () => ({ ok: true }))

    const skipped = await runInitCommand(['--targets=cursor', '--no-rules'], {
      isInteractive: () => true,
      promptLine: promptSkip,
      subscribe,
    })
    expect(skipped?.updates).toEqual({ status: 'skipped' })
    expect(subscribe).not.toHaveBeenCalled()

    // Reset preferences to test invalid -> retry flow
    await fs.rm(path.join(home, '.config', 'tinypivot', 'preferences.json'), { force: true })
    const promptRetry = vi.fn()
      .mockResolvedValueOnce('not-an-email')
      .mockResolvedValueOnce('retry@example.com')

    const retried = await runInitCommand(['--targets=cursor', '--no-rules'], {
      isInteractive: () => true,
      promptLine: promptRetry,
      subscribe,
    })
    expect(promptRetry).toHaveBeenCalledTimes(2)
    expect(subscribe).toHaveBeenCalledWith('retry@example.com', 'free')
    expect(retried?.updates).toEqual({ status: 'subscribed', alreadySubscribed: undefined })
  })

  it('skips prompt for --no-email, -y, --json, --dry-run, and non-interactive runs', async () => {
    const promptLine = vi.fn(async () => 'never@example.com')
    const subscribe = vi.fn(async () => ({ ok: true }))

    await runInitCommand(['--targets=cursor', '--no-rules', '--no-email'], { isInteractive: () => true, promptLine, subscribe })
    await runInitCommand(['--targets=cursor', '--no-rules', '-y'], { isInteractive: () => true, promptLine, subscribe })
    await runInitCommand(['--targets=cursor', '--no-rules', '--json'], { isInteractive: () => true, promptLine, subscribe })
    await runInitCommand(['--targets=cursor', '--no-rules', '--dry-run'], { isInteractive: () => true, promptLine, subscribe })
    await runInitCommand(['--targets=cursor', '--no-rules'], { isInteractive: () => false, promptLine, subscribe })

    expect(promptLine).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('supports --email=<addr>, rejects invalid --email, and does not fail init when offline', async () => {
    const bad = await runInitCommand(['--targets=cursor', '--email=bogus', '--no-rules', '--json'])
    expect(bad).toMatchObject({ ok: false, exitCode: 1 })
    expect(bad?.error).toContain('Invalid email address')

    const subscribeOk = vi.fn(async () => ({ ok: true, alreadySubscribed: true }))
    const okRes = await runInitCommand(['--targets=cursor', '--email=Alice@Example.com', '--no-rules', '--json'], {
      subscribe: subscribeOk,
    })
    expect(okRes).toMatchObject({ ok: true, exitCode: 0, updates: { status: 'subscribed', alreadySubscribed: true } })
    expect(subscribeOk).toHaveBeenCalledWith('alice@example.com', 'free')

    const subscribeFail = vi.fn(async () => ({ ok: false }))
    const offlineRes = await runInitCommand(['--targets=cursor', '--email=offline@example.com', '--no-rules'], {
      subscribe: subscribeFail,
    })
    expect(offlineRes).toMatchObject({ ok: true, exitCode: 0, updates: { status: 'failed' } })
  })
})
