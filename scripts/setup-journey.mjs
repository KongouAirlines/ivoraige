import { isHostUuid } from '../src/host-shell.mjs'

// Required checks for the offline desktop candidate. A false check is a
// measured failure. A null observation means it could not be checked.
const stages = ['install', 'open', 'window', 'page', 'tray', 'close', 'reopen', 'maintenance', 'probe']
const trayActions = new Map([
  ['available', true], ['install', false], ['missing', false], ['disabled', false], ['busy', false], ['unknown', null],
])
const variants = ['core', 'web', 'desktop']
const repairResults = ['applied', 'close-required', 'permission', 'generic', 'other', 'unknown']
const diagnostics = ['webView2', 'trayMatchesActive', 'pairingFailed', 'desktopProcessSeen',
  'repairRevisionChanged', 'repairSlotChanged', 'repairFilesReady', 'oldTrayResident', 'ownerPermissionsUnverified']
const checks = {
  desktopSelected: 'desktop-not-selected',
  traySelected: 'tray-not-selected',
  installed: 'installation-not-confirmed',
  desktopExe: 'desktop-exe-missing',
  webFiles: 'web-files-missing',
  trayExe: 'tray-exe-missing',
  openClicked: 'open-not-invoked',
  setupClosed: 'setup-not-closed',
  windowVisible: 'window-not-visible',
  pageReady: 'page-not-ready',
  trayOpenAvailable: 'tray-open-unavailable',
  windowClosed: 'window-not-closed',
  reopenedVisible: 'reopened-window-not-visible',
  reopenedReady: 'reopened-page-not-ready',
  maintenance: 'maintenance-unavailable',
}

export function assessSetupJourney(raw) {
  // Never copy guest messages, command lines, URLs or paths into the host report.
  const failureStage = stages.includes(raw?.failureStage) ? raw.failureStage : null
  const stage = raw?.stage === 'done' || stages.includes(raw?.stage) ? raw.stage : null
  const observations = {
    activeVariant: variants.includes(raw?.activeVariant) ? raw.activeVariant : null,
    hostGeneration: isHostUuid(raw?.hostGeneration) ? raw.hostGeneration : null,
    trayActionBefore: trayActions.has(raw?.trayActionBefore) ? raw.trayActionBefore : null,
    trayAction: trayActions.has(raw?.trayAction) ? raw.trayAction : null,
    repairResult: repairResults.includes(raw?.repairResult) ? raw.repairResult : null,
    repairVariant: variants.includes(raw?.repairVariant) ? raw.repairVariant : null,
    cliExit: Number.isInteger(raw?.cliExit) ? raw.cliExit : null,
    probeLine: Number.isSafeInteger(raw?.probeLine) && raw.probeLine > 0 ? raw.probeLine : null,
  }
  let complete = stage === 'done' && raw.failureStage === null && observations.activeVariant !== null
  for (const key of [...Object.keys(checks), ...diagnostics]) {
    const value = raw?.[key]
    observations[key] = typeof value === 'boolean' ? value : null
    if (observations[key] === null && (key in checks || value != null)) complete = false
  }
  if (observations.windowVisible && !observations.desktopProcessSeen) complete = false
  if (observations.trayOpenAvailable && observations.trayMatchesActive === null) complete = false
  if ((raw?.trayAction != null || observations.trayOpenAvailable) &&
    trayActions.get(observations.trayAction) !== observations.trayOpenAvailable) complete = false

  // Preserve all observed failures. A menu offering installation or a window
  // timeout alone cannot establish why the workbench failed to open.
  const signals = []
  const { desktopSelected, installed, activeVariant, trayMatchesActive, pairingFailed, webView2 } = observations
  if (installed && desktopSelected && activeVariant && activeVariant !== 'desktop') {
    signals.push('active-variant-mismatch')
  }
  if (observations.ownerPermissionsUnverified && observations.cliExit === 3) signals.push('owner-permissions-unverified')
  if (webView2 === false) signals.push('webview2-missing')
  const { repairResult, repairRevisionChanged, repairSlotChanged, oldTrayResident } = observations
  if (trayMatchesActive === false || (repairSlotChanged && oldTrayResident)) signals.push('stale-tray-instance')
  if (pairingFailed === true) signals.push('pairing-failed')
  for (const [key, signal] of Object.entries(checks)) {
    if (observations[key] !== false) continue
    if ((key === 'desktopExe' || key === 'webFiles') && (!installed || activeVariant !== 'desktop')) continue
    if (key === 'trayExe' && (!installed || !observations.traySelected)) continue
    signals.push(key === 'trayOpenAvailable' && observations.trayAction === 'install' ? 'tray-offers-install' : signal)
  }
  if (observations.trayActionBefore === 'install' && !signals.includes('tray-offers-install')) {
    signals.push('tray-offers-install')
  }

  // The 08dcf20 candidate's Apply / repair commits a fresh revision and
  // release directory even for an unchanged selection (src/install-slots.mjs).
  if (observations.maintenance) {
    const { repairVariant, repairFilesReady } = observations
    if (!repairResult || repairResult === 'unknown') complete = false
    else if (repairResult !== 'applied') signals.push('repair-not-applied')
    else if (!repairRevisionChanged || !repairSlotChanged || !repairVariant ||
      repairFilesReady === null || oldTrayResident === null) complete = false
    if (repairVariant && repairVariant !== 'desktop') signals.push('repair-variant-mismatch')
    if (repairFilesReady === false) signals.push('repair-files-missing')
  }
  if (!complete) signals.push('unconfirmed')
  return { passed: signals.length === 0, reason: signals[0] ?? null, signals, stage, failureStage, observations }
}
