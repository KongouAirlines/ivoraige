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
    installed: async () => ({ entries }),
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
