import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageJourney, reportJourney } from '../scripts/run-setup-journey.mjs'
import { test } from 'node:test'
import { assessSetupJourney } from '../scripts/setup-journey.mjs'

// Synthetic probe results only. No setup binary, real user files or GUI.
const desktop = {
  stage: 'done', failureStage: null,
  desktopSelected: true, traySelected: true, installed: true, activeVariant: 'desktop',
  desktopExe: true, webFiles: true, trayExe: true, openClicked: true, setupClosed: true,
  desktopProcessSeen: true, windowVisible: true, pageReady: true, windowClosed: true,
  trayAction: 'available', trayOpenAvailable: true,
  reopenedVisible: true, reopenedReady: true, maintenance: true,
  webView2: null, trayMatchesActive: true, pairingFailed: null, hostGeneration: null,
  repairResult: 'applied', repairRevisionChanged: true, repairSlotChanged: true, oldTrayResident: false,
  repairVariant: 'desktop', repairFilesReady: true,
}

test('offline setup requires a visible and usable desktop twice, including the tray route', () => {
  const generation = '92658de5-5b5b-4f09-a770-4437bd674690'
  const result = assessSetupJourney({ ...desktop, hostGeneration: generation })
  assert.equal(result.passed, true)
  assert.equal(result.reason, null)
  assert.deepEqual(result.signals, [])
  assert.equal(result.observations.hostGeneration, generation)
  assert.equal(result.observations.pairingFailed, null)
  for (const [key, signal] of Object.entries({
    windowVisible: 'window-not-visible', pageReady: 'page-not-ready',
    reopenedVisible: 'reopened-window-not-visible', reopenedReady: 'reopened-page-not-ready',
  })) {
    for (const value of [false, null, 'opening']) {
      const failed = assessSetupJourney({ ...desktop, [key]: value, desktopProcessSeen: true, status: 'opening' })
      assert.equal(failed.passed, false, key)
      assert.equal(failed.reason, value === false ? signal : 'unconfirmed', key)
    }
  }
})

test('window and tray claims require a matching desktop process, active tray and actual menu action', () => {
  for (const key of ['desktopProcessSeen', 'trayMatchesActive', 'trayAction']) {
    const input = { ...desktop }
    delete input[key]
    assert.equal(assessSetupJourney(input).reason, 'unconfirmed', key)
    assert.equal(assessSetupJourney({ ...desktop, [key]: null }).reason, 'unconfirmed', key)
  }
  assert.equal(assessSetupJourney({ ...desktop, desktopProcessSeen: false }).reason, 'unconfirmed')
  assert.equal(assessSetupJourney({ ...desktop, trayMatchesActive: false }).reason, 'stale-tray-instance')
  assert.deepEqual(assessSetupJourney({ ...desktop, trayOpenAvailable: false }).signals,
    ['tray-open-unavailable', 'unconfirmed'])
})

test('injected selection, component and launch failures remain distinguishable', () => {
  for (const [fault, signal] of [
    [{ desktopSelected: false, activeVariant: 'core', desktopExe: false, webFiles: false }, 'desktop-not-selected'],
    [{ traySelected: false, trayExe: false }, 'tray-not-selected'],
    [{ activeVariant: 'web', desktopExe: false }, 'active-variant-mismatch'],
    [{ installed: false }, 'installation-not-confirmed'],
    [{ desktopExe: false }, 'desktop-exe-missing'],
    [{ webFiles: false }, 'web-files-missing'],
    [{ trayExe: false }, 'tray-exe-missing'],
    [{ openClicked: false }, 'open-not-invoked'],
    [{ windowClosed: false }, 'window-not-closed'],
  ]) {
    const result = assessSetupJourney({ ...desktop, ...fault })
    assert.equal(result.passed, false, signal)
    assert.deepEqual(result.signals, [signal])
  }
})

test('only a matching CLI error and exit status identify the owner-permission failure', () => {
  const failed = { ...desktop, windowVisible: false, cliExit: 3 }
  assert.equal(assessSetupJourney(failed).reason, 'window-not-visible')
  const observed = { ...failed, ownerPermissionsUnverified: true }
  assert.equal(assessSetupJourney(observed).reason, 'owner-permissions-unverified')
  assert.equal(assessSetupJourney({ ...observed, cliExit: 1 }).reason, 'window-not-visible')
})

test('a specific diagnosis needs direct evidence in addition to the symptom', () => {
  for (const [symptom, symptomCode, evidence, diagnosis] of [
    [{ windowVisible: false }, 'window-not-visible', { webView2: false }, 'webview2-missing'],
    [{ trayAction: 'missing', trayOpenAvailable: false }, 'tray-open-unavailable', { trayMatchesActive: false }, 'stale-tray-instance'],
    [{ pageReady: false }, 'page-not-ready', { pairingFailed: true }, 'pairing-failed'],
  ]) {
    const input = { ...desktop, ...symptom }
    assert.deepEqual(assessSetupJourney(input).signals, [symptomCode])
    const result = assessSetupJourney({ ...input, ...evidence })
    assert.equal(result.passed, false)
    assert.equal(result.reason, diagnosis)
    assert.deepEqual(result.signals, [diagnosis, symptomCode])
  }
})

test('the tray install prompt is distinct from an inaccessible action and a stale instance', () => {
  assert.equal(assessSetupJourney({ ...desktop, trayAction: 'available' }).passed, true)
  for (const trayAction of ['install', 'missing', 'disabled', 'busy']) {
    const result = assessSetupJourney({ ...desktop, trayAction, trayOpenAvailable: false })
    assert.deepEqual(result.signals, [trayAction === 'install' ? 'tray-offers-install' : 'tray-open-unavailable'])
    assert.equal(result.observations.trayAction, trayAction)
    assert.equal(assessSetupJourney({ ...desktop, trayAction }).reason, 'unconfirmed')
  }
  assert.equal(assessSetupJourney({ ...desktop, trayAction: 'unknown' }).passed, false)
})

test('a menu refresh can clear a busy state but cannot hide a previous install prompt', () => {
  for (const trayActionBefore of ['busy', 'disabled', 'install']) {
    const result = assessSetupJourney({ ...desktop, trayActionBefore })
    assert.equal(result.observations.trayActionBefore, trayActionBefore)
    assert.deepEqual(result.signals, trayActionBefore === 'install' ? ['tray-offers-install'] : [])
  }
  const prompt = assessSetupJourney({ ...desktop, trayActionBefore: 'install', trayAction: 'install', trayOpenAvailable: false })
  assert.deepEqual(prompt.signals, ['tray-offers-install'])
})

test('the maintenance button alone does not establish a successful repair of the candidate', () => {
  const unchanged = { ...desktop, repairRevisionChanged: false, repairSlotChanged: false, oldTrayResident: null }
  for (const repairResult of ['close-required', 'permission', 'generic', 'other']) {
    const result = assessSetupJourney({ ...unchanged, repairResult })
    assert.equal(result.observations.repairResult, repairResult)
    assert.deepEqual(result.signals, ['repair-not-applied'])
  }
  for (const fault of [
    { repairResult: null }, { repairResult: 'unknown' }, { repairRevisionChanged: false },
    { repairRevisionChanged: null }, { repairSlotChanged: false }, { repairSlotChanged: null },
    { oldTrayResident: null },
  ]) {
    assert.equal(assessSetupJourney({ ...desktop, ...fault }).reason, 'unconfirmed')
  }
  const absent = assessSetupJourney({ ...desktop, trayMatchesActive: null, trayAction: null,
    trayOpenAvailable: false, oldTrayResident: null })
  assert.deepEqual(absent.signals, ['tray-open-unavailable', 'unconfirmed'])
})

test('repair retains the desktop files and leaves no tray running from the previous release', () => {
  for (const repairVariant of ['web', 'core']) {
    assert.equal(assessSetupJourney({ ...desktop, repairVariant }).reason, 'repair-variant-mismatch')
  }
  for (const fault of [
    { repairVariant: null }, { repairVariant: 'other' }, { repairFilesReady: null }, { repairFilesReady: 'true' },
  ]) {
    assert.equal(assessSetupJourney({ ...desktop, ...fault }).reason, 'unconfirmed')
  }
  const missing = assessSetupJourney({ ...desktop, repairFilesReady: false })
  assert.deepEqual(missing.signals, ['repair-files-missing'])
  const unreadable = assessSetupJourney({ ...desktop, repairFilesReady: null })
  assert.equal(unreadable.observations.repairFilesReady, null)
  assert.deepEqual(unreadable.signals, ['unconfirmed'])
  // The guest scans the previous release path, even if the original PID has exited.
  const stale = assessSetupJourney({ ...desktop, oldTrayResident: true })
  assert.deepEqual(stale.signals, ['stale-tray-instance'])
  const pending = assessSetupJourney({ ...desktop, oldTrayResident: null, repairFilesReady: false })
  assert.deepEqual(pending.signals, ['repair-files-missing', 'unconfirmed'])
})

test('the same run can expose several symptoms without identifying a cause', () => {
  const result = assessSetupJourney({
    ...desktop, setupClosed: false, windowVisible: false, pageReady: null,
    trayAction: null, trayOpenAvailable: false, windowClosed: null, reopenedVisible: null, reopenedReady: null,
    trayMatchesActive: null, maintenance: false, repairResult: null, repairRevisionChanged: null,
    repairSlotChanged: null, oldTrayResident: null,
  })
  assert.deepEqual(result.signals, [
    'setup-not-closed', 'window-not-visible', 'tray-open-unavailable', 'maintenance-unavailable', 'unconfirmed',
  ])
  assert.equal(result.observations.webView2, null)
  assert.equal(result.observations.trayMatchesActive, null)
  assert.equal(result.observations.pairingFailed, null)
})

test('partial or interrupted probes cannot pass or hide directly observed failures', () => {
  for (const input of [null, {}, { ...desktop, stage: 'page' }, { ...desktop, failureStage: 'probe' },
    { ...desktop, activeVariant: null }, { ...desktop, webView2: 'false' }]) {
    assert.equal(assessSetupJourney(input).reason, 'unconfirmed')
  }
  const result = assessSetupJourney({ stage: 'window', failureStage: 'window', webView2: false, probeLine: 81 })
  assert.equal(result.failureStage, 'window')
  assert.equal(result.observations.probeLine, 81)
  assert.deepEqual(result.signals, ['webview2-missing', 'unconfirmed'])
})

test('guest paths, pairing URLs and arbitrary messages never enter the diagnostic report', () => {
  const sensitive = 'C:\\Users\\example https://localhost/?pair=test-token'
  const result = assessSetupJourney({
    ...desktop, error: sensitive, stage: sensitive, failureStage: sensitive, activeVariant: sensitive,
    hostGeneration: sensitive, webFiles: [sensitive], webView2: { detail: sensitive },
    probeLine: sensitive, trayAction: sensitive, trayActionBefore: sensitive, desktopProcessSeen: sensitive,
    repairResult: sensitive, repairRevisionChanged: sensitive, repairSlotChanged: sensitive, oldTrayResident: sensitive,
    repairVariant: sensitive, repairFilesReady: sensitive,
  })
  assert.equal(result.passed, false)
  assert.equal(JSON.stringify(result).includes('test-token'), false)
})

test('stage isolates one offline archive and keeps the workspace out of Sandbox', async t => {
  const root = await mkdtemp(join(tmpdir(), 'setup & test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const run = join(root, 'new run')
  const archive = join(root, 'ivoraige-test-setup-offline-win32-x64.zip')
  await writeFile(archive, 'fixture')
  await writeFile(join(root, 'unrelated'), 'unrelated')
  await assert.rejects(stageJourney(archive.replace('offline', 'online'), run), /offline Windows/)
  const { config, bytes, sha256 } = await stageJourney(archive, run)
  const xml = await readFile(config, 'utf8')
  assert.match(xml, /<Networking>Disable<\/Networking>/)
  assert.match(xml, /<ClipboardRedirection>Disable<\/ClipboardRedirection>/)
  assert.ok(xml.includes('setup &amp; test-'))
  assert.equal(xml.match(/<MappedFolder>/g).length, 2)
  assert.ok(xml.includes('C:\\Input</SandboxFolder><ReadOnly>true'))
  assert.ok(xml.includes('C:\\Results</SandboxFolder><ReadOnly>false'))
  assert.deepEqual((await readdir(join(run, 'input'))).sort(), [
    'offline.zip', 'setup-journey-windows.cs', 'setup-journey-windows.ps1', 'start-setup-journey.ps1', 'windows-workbench.ps1',
  ])
  assert.deepEqual(await readdir(join(run, 'results')), [])
  assert.equal(bytes, 7)
  assert.match(sha256, /^[0-9a-f]{64}$/)
  await assert.rejects(stageJourney(archive, run), { code: 'EEXIST' })
})

test('a missing session, interrupted write or probe failure cannot report GUI success', async t => {
  const root = await mkdtemp(join(tmpdir(), 'setup-report-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const results = join(root, 'results')
  await mkdir(results)
  await writeFile(join(root, 'archive.json'), JSON.stringify({ bytes: 7, sha256: 'a'.repeat(64) }))
  const guest = { phase: 'finished', probeExit: 0, build: 26100 }
  const status = async fields => writeFile(join(results, 'guest.json'), '\uFEFF' + JSON.stringify({ ...guest, ...fields }))
  const journey = join(results, 'journey.json')
  assert.equal((await reportJourney(root)).reason, 'probe-incomplete')
  await status({})
  await writeFile(journey, '{"stage":')
  assert.equal((await reportJourney(root)).passed, false)
  await writeFile(journey, JSON.stringify(desktop))
  for (const fields of [{ phase: 'interacting' }, { probeExit: 1 }, { build: null }]) {
    await status(fields)
    assert.equal((await reportJourney(root)).reason, 'probe-incomplete')
  }
  await status({})
  assert.equal((await reportJourney(root)).passed, true)
  await writeFile(journey, JSON.stringify({ ...desktop, maintenance: false }))
  assert.equal((await reportJourney(root)).reason, 'maintenance-unavailable')
})
