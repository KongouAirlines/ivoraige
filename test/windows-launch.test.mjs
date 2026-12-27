// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { runWindowsLauncher } from '../src/windows-launch.mjs'

const dataDir = resolve('custom 数据')
const domain = ['--data-dir', dataDir]

function simulate(entries, overrides = {}) {
  const calls = []
  const warnings = []
  const dispatch = name => async options => { calls.push([name, options]); return 0 }
  const run = args => runWindowsLauncher([...args, ...domain], {
    installed: async () => ({ entries, scope: 'user' }),
    boot: async () => false,
    tray: dispatch('tray'), web: dispatch('web'), desktop: dispatch('desktop'),
    stderr: { write: line => warnings.push(line) },
    ...overrides,
  })
  return { calls, warnings, run }
}

test('all eight choices route only to installed entries, without a mandatory tray', async () => {
  for (const web of [false, true]) for (const desktop of [false, true]) for (const tray of [false, true]) {
    const { calls, run } = simulate({ desktop, web, tray })
    if (!desktop && !web && !tray) await assert.rejects(run([]), /ivoraige-cli.exe/)
    else assert.equal(await run([]), 0)
    const expected = tray ? [['tray', domain]] : []
    if (desktop) expected.push(['desktop', domain])
    else if (web) expected.push(['web', { dataDir, shell: true, settingsOnly: false }])
    assert.deepEqual(calls, expected)
  }
})

test('an explicit view is required to be selected before starting anything, including a tray', async () => {
  for (const [view, flag] of [['web', '--web'], ['desktop', '--desktop'], ['tray', '--tray-only']]) {
    const { calls, run } = simulate({ desktop: true, web: true, tray: true, [view]: false })
    await assert.rejects(run([flag]), { code: 'COMPONENT_MISSING', details: { reason: 'entry-not-selected', entry: view } })
    assert.deepEqual(calls, [])
  }
})

test('settings and one-time view overrides are passed to just the chosen workbench', async () => {
  const { calls, run } = simulate({ desktop: true, web: true, tray: true })
  assert.equal(await run(['--web', '--settings']), 0)
  assert.equal(await run(['--settings']), 0)
  assert.equal(await run(['--tray-only']), 0)
  assert.deepEqual(calls, [
    ['tray', domain], ['web', { dataDir, shell: true, settingsOnly: true }],
    ['tray', domain], ['desktop', ['--settings', ...domain]],
    ['tray', domain],
  ])
})

test('a leftover sign-in shortcut cannot silently switch from a removed tray to a workbench', async () => {
  for (const tray of [true, false]) {
    const { calls, run } = simulate({ desktop: true, web: true, tray })
    assert.equal(await run(['--login']), 0)
    assert.deepEqual(calls, tray ? [['tray', domain]] : [])
  }
})

test('a broken tray does not block direct opening or turn a broken desktop into a Web launch', async () => {
  const missing = async () => { throw new Error('Missing tray file') }
  const { calls, run, warnings } = simulate({ desktop: true, web: true, tray: true }, { tray: missing })
  assert.equal(await run([]), 0)
  assert.deepEqual(calls, [['desktop', domain]])
  assert.match(warnings[0], /Missing tray file/)
  await assert.rejects(run(['--tray-only']), /Missing tray file/)
  const failure = simulate({ desktop: true, web: true, tray: false }, {
    desktop: async () => { throw new Error('Repair desktop') }, web: async () => 4,
  })
  await assert.rejects(failure.run([]), /Repair desktop/)
  assert.equal(await failure.run(['--web']), 4)
})

test('only the default shortcut may hand off a scheduled user update before opening a view', async () => {
  const entries = { desktop: true, web: true, tray: true }
  const calls = []
  const boot = async () => { calls.push('boot'); return true }
  const options = {
    installed: async () => ({ entries, scope: 'user' }),
    boot, preference: 'desktop', minimized: false,
    tray: async () => { calls.push('tray'); return 0 },
    desktop: async () => { calls.push('desktop'); return 0 },
    web: async () => { calls.push('web'); return 0 },
  }
  assert.equal(await runWindowsLauncher([], options), 0)
  assert.deepEqual(calls, ['boot'])
  for (const args of [['--login'], ['--settings'], ['--tray-only'], ['--web'], ['--desktop'], domain])
    assert.equal(await runWindowsLauncher(args, options), 0)
  assert.equal(calls.filter(name => name === 'boot').length, 1)
  assert.ok(calls.includes('web'))
  for (const override of [{ installed: async () => ({ entries, scope: 'machine' }) },
    { boot: async () => { throw new Error('stale') } }]) {
    calls.length = 0
    await runWindowsLauncher([], { ...options, ...override })
    assert.deepEqual(calls, ['tray', 'desktop'])
  }
})

test('invalid arguments and invalid installations have no launch side effects', async () => {
  const { calls, run } = simulate({ desktop: true, web: true, tray: true })
  for (const args of [['--other'], ['--desktop', '--web'], ['--data-dir', 'relative'],
    domain, ['--login', '--settings'], ['--settings', '--tray-only']])
    await assert.rejects(run(args), /ivoraige.exe/)
  assert.deepEqual(calls, [])
  const absent = simulate({}, { installed: async () => null })
  await assert.rejects(absent.run([]), /installation directory/)
  assert.deepEqual(absent.calls, [])
})

test('installed startup preferences are hints and never override explicit intent or a removed view', async () => {
  const both = { web: true, desktop: true, tray: true }
  const { calls, run } = simulate(both, { preference: 'web', minimized: true })
  await run([])
  await run(['--desktop'])
  await run(['--login'])
  assert.deepEqual(calls.filter(([entry]) => entry !== 'tray'), [
    ['web', { dataDir, shell: true, settingsOnly: false }],
    ['desktop', domain],
    ['web', { dataDir, shell: true, settingsOnly: false }],
  ])
  const removed = simulate({ ...both, web: false }, { preference: 'web', minimized: true })
  await removed.run([])
  await removed.run(['--settings'])
  assert.deepEqual(removed.calls.filter(([entry]) => entry === 'desktop'), [
    ['desktop', ['--minimized', ...domain]], ['desktop', ['--settings', ...domain]],
  ])
})

test('the result pipe waits for a bounded per-entry reply, including a split line', async () => {
  const { startWithFeedback } = await import('../scripts/shell-domain.mjs')
  const launch = (body, options) => startWithFeedback(process.execPath, ['-e', body], options)
  assert.equal(await launch("process.stdout.write('window-'); setTimeout(() => process.stdout.write('ready\\n'), 30)"),
    'window-ready')
  assert.equal(await launch("console.log('tray-ready')", { tray: true }), 'tray-ready')
  assert.equal(await launch("console.log('opening-web')", { browser: true }), 'opening-web')
  for (const reason of ['host-permissions', 'window-cancelled', 'webview-missing'])
    await assert.rejects(launch('console.log(' + JSON.stringify(reason) + ')'), { details: { reason } })
  for (const body of ["console.log('opening-web')", "process.exit(0)", "console.log('X'.repeat(512))"])
    await assert.rejects(launch(body), { details: { reason: 'window-failed' } })
  await assert.rejects(launch("setTimeout(() => {}, 250)", { timeout: 50 }), { details: { reason: 'window-timeout' } })
})
