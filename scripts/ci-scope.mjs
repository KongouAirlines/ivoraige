// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const linux = 'ubuntu-latest', windows = 'windows-latest', mac = 'macos-latest'
const platforms = Object.freeze([linux, windows, mac])
const everything = Object.freeze({ mode: 'full', platforms,
  desktop: true, tray: true, mac: true, installer: true, python: true, smoke: true })
const plan = 'docs/plan/0.1.x/'
const indexes = new Set([
  'README.md', 'desktop-ui-roadmap.md', 'first-run.md', 'first-run-delivery.md', 'first-run-entries.md',
  'installation.md', 'desktop-lifecycle.md', 'releases.md', 'domains.md', 'phase2-page-migration.md',
  'rollout.md', 'maintenance-review.md', 'work-packages.md', 'validation.md',
])

export function isPlanningPath(path) {
  if (typeof path !== 'string') return false
  if (path.startsWith(plan) && indexes.has(path.slice(plan.length))) return true
  return /^docs\/plan\/(?:0\.1\.x\/(?:packages|validation)|follow-ups)\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(path)
}

// Match overlapping capabilities independently. A shared entry can need
// multiple native probes without forcing unrelated packaging or Python work.
const probes = {
  desktop: [
    /^web\/(?:app\.jsx|index\.html|(?:host-session|client)\.mjs)$/,
    /^desktop\/(?!src\/(?:mac_quit|quit_flow)\.rs$|tests\/macos)/,
    /^scripts\/(?:desktop[^/]*|shell-domain|smoke-package-process|build-windows-probe|build-web|web-client-build)\.mjs$/,
    /^src\/(?:(?:windows-|web-)?launch|desktop-preferences|http|host-(?:client|control|session|shell|transport))\.mjs$/,
    /^test\/(?:native\/(?:owner-window|welcome-|windows-workbench)|fixtures\/(?:windows-(?:desktop|workbench)|view-lifecycle|cleanup))/,
  ],
  tray: [
    /^(?:tray\/|native\/windows\/|scripts\/(?:tray|shell-domain|build-windows-(?:host|probe))\.mjs$)/,
    /^src\/(?:tray-setup|launch|web-assets|data-directory|windows-(?:installation|native|launch|updates)|host-(?:artifacts|notification|client|shell|transport))\.mjs$/,
    /^test\/(?:native\/(?:tray-|host-build-)|fixtures\/(?:windows-(?:tray|volume-root)|cleanup)|host-tray-windows)/,
  ],
  mac: [
    /^desktop\/(?!src\/(?:instance|webview_runtime)\.rs$)/,
    /^(?:scripts\/(?:desktop-stop|shell-domain)|src\/host-(?:client|shell|transport))\.mjs$/,
  ],
  installer: [
    /^(?:installer\/|native\/windows\/|scripts\/(?:build-(?:managed-update|setup|windows-installer)|windows-|setup-archives|verify-setup))/,
    /^src\/(?:windows-|install-|managed-|mcp-configuration|host-artifacts|tray-setup)/,
    /^test\/(?:native\/(?:windows-(?:installed|setup|update)|setup-journey-windows)|windows-|install-plan)/,
  ],
  python: [
    /(?:\.py$|^sidecars\/|^plugins\/mineru\/|^scripts\/(?:licenses\/|build-(?:pdf|babeldoc|release)|pdf-runtime|setup-pdf))/,
    /^(?:LICENSE|COPYING|docs\/plan\/0\.1\.x\/pdf-closure-inventory\.json)/,
  ],
  smoke: [
    /^(?:scripts\/(?:build(?:\.mjs|-distribution|-release|-web|-windows-host)|release-|setup-dsh|web-client-build|pack-npm|smoke-package|verify-release|desktop|tray|shell-domain)|tray\/bridge\.mjs)/,
    /^src\/(?:app\.|(?:cli|mcp)(?:-entry)?\.|dsh-bridge|launch|web-launch|runtime\.|host-(?:artifacts|bootstrap)|plugin-(?:install|location))/,
    /^test\/(?:entries|smoke-package|dependency-closure|release-docs)/,
  ],
}

// Shared identity/realpath, platform launch and release checks require macOS.
// Plain service contracts and settings do not inherit the OS of their caller.
const portable = /^(?:host-(?:domain|permissions|socket-directory|shell|transport)|store-lock|data-directory|shell-domain|web-launch|components\.|plugin-(?:install|delivery|profile)|profile-sharing|portable-|release-docs|smoke-package|dsh-bridge)/
const release = /^scripts\/(?:build(?:\.mjs|-distribution|-release|-plugin)|release-|audit-release|setup-dsh|pack-npm|verify-(?:candidate|release)|smoke-distribution)/
const system = /^(?:host-(?:artifacts|bootstrap|client|entry|maintenance|notification|observation|process|session|summary)|entry-lifecycle|release-media|resource-retention|(?:babeldoc|mineru)-plugin|pdf-(?:import|runtime)|smoke-pdf|export\.|tasks\.|sidecar|component-|entries\.|cli\.|launch|build[_-](?:babeldoc|pdf|managed|setup))/
const winOnly = /^(?:windows-|host-(?:windows-|tray-windows)|install-|managed-|setup-(?:archives|pdf)|desktop-preferences|tray[.-]|build-windows-|run-sandbox)/
const programBundle = /^(?:(?:src\/)?bundles\/[^/]+\/(?:package\.json|cordis\.patch\.yml)|scripts\/program-bundles\.mjs)$/
const known = /^(?:docs|test|plugins|sidecars|examples|scripts|evaluation|experiments|web|tray|desktop|installer|native\/windows|\.vscode)\/|^src\/.+\.(?:mjs|ts)$/
const rootFiles = /^(?:(?:README(?:\.zh-CN)?|AGENTS|CHANGELOG|CONTRIBUTING|SECURITY|THIRD_PARTY)\.md|COPYING(?:\.LESSER)?|LICENSE|\.gitignore)$/
const policy = /^(?:scripts\/(?:ci-scope|check-planning-docs)\.mjs|test\/ci-(?:scope|policy)\.test\.mjs)$/

// Prose can require a regression without adding another runner to a code PR.
function include(path, jobs, targets) {
  if (path.endsWith('.md')) {
    if (path === 'THIRD_PARTY.md') jobs.python = true
    return
  }
  for (const [job, patterns] of Object.entries(probes))
    if (patterns.some(pattern => pattern.test(path))) jobs[job] = true

  if (programBundle.test(path)) {
    jobs.smoke = true
    targets.add(linux).add(windows)
    return
  }
  if (path.startsWith('desktop/')) return // the desktop and mac probes pick the OS
  const file = path.replace(/^(?:src|test(?:\/fixtures)?|scripts)\//, '')
  if (/^(?:installer|tray|native\/windows|test\/native)\//.test(path) || winOnly.test(file)) targets.add(windows)
  else if (portable.test(file) || release.test(path) || /^(?:plugins|experiments\/vendor)\//.test(path))
    targets.add(linux).add(windows).add(mac)
  else if (system.test(file) || path.startsWith('sidecars/')) targets.add(linux).add(windows)
  else targets.add(linux)
}

const modes = new Set(['100644', '100755', '120000', '160000'])

function validRecord({ status, oldMode, newMode }) {
  if (status === 'A') return oldMode === '000000' && modes.has(newMode)
  if (status === 'D') return modes.has(oldMode) && newMode === '000000'
  if (!modes.has(oldMode) || !modes.has(newMode)) return false
  return status === (oldMode.slice(0, 3) === newMode.slice(0, 3) ? 'M' : 'T')
}

export function classifyChanges(changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 300) return everything
  const result = { mode: 'planning', platforms: [], desktop: false, tray: false, mac: false,
    installer: false, python: false, smoke: false }
  const seen = new Set(), targets = new Set()
  for (const change of changes) {
    if (!change || !validRecord(change)) return everything
    const { status, path, oldMode, newMode } = change
    if (typeof path !== 'string' || !path || /[\\\x00-\x1f]|(?:^|\/)\.{0,2}(?:\/|$)/.test(path) ||
        seen.has(path) || policy.test(path) || !(known.test(path) || rootFiles.test(path) || programBundle.test(path))) return everything
    seen.add(path)
    if (isPlanningPath(path) && newMode === '100644' && (status === 'A' || oldMode === '100644')) continue
    result.mode = 'scoped'
    include(path, result, targets)
  }
  if (result.desktop || result.tray || result.installer) targets.add(windows)
  if (result.mac) targets.add(mac)
  if (!targets.size && result.mode !== 'planning') targets.add(linux)
  result.platforms = platforms.filter(os => targets.has(os))
  return result
}

function git(cwd, ...args) {
  const bytes = execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    maxBuffer: 1024 * 1024, timeout: 15000 })
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

// --no-renames converts a move to D+A. Check both paths and never take the planning shortcut.
function diff(cwd, from, to) {
  const fields = git(cwd, 'diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-relative',
    '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', from, to, '--').split('\0')
  if (fields.pop() !== '' || fields.length % 2) throw new Error('Incomplete Git diff')
  const changes = []
  for (let i = 0; i < fields.length; i += 2) {
    const header = /^:([0-7]{6}) ([0-7]{6}) [a-f0-9]{40} [a-f0-9]{40} ([ADMT])$/.exec(fields[i])
    if (!header || !fields[i + 1]) throw new Error('Unexpected Git diff record')
    changes.push({ status: header[3], path: fields[i + 1], oldMode: header[1], newMode: header[2] })
  }
  return changes
}

// Local historical comparisons may explicitly pass merge: null. In CI check
// that the PR and its actual merge candidate agree on paths, modes and status.
export function readChanges({ base = process.env.BASE_SHA, head = process.env.HEAD_SHA,
  merge = process.env.GITHUB_SHA, cwd = process.cwd(), event = process.env.EVENT_NAME ?? 'pull_request',
  ref = process.env.GITHUB_REF } = {}) {
  const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && value !== '0'.repeat(40)
  if (!sha(base) || !sha(head) || (merge !== null && !sha(merge))) throw new Error('Invalid commit IDs')
  if (git(cwd, 'rev-parse', '--is-shallow-repository').trim() !== 'false') throw new Error('Incomplete Git history')
  if (event === 'push') {
    if (ref !== 'refs/heads/main' || head !== merge || base === head || git(cwd, 'rev-parse', 'HEAD').trim() !== head)
      throw new Error('Expected current main push')
    git(cwd, 'merge-base', '--is-ancestor', base, head)
    return diff(cwd, base, head)
  }
  if (event !== 'pull_request') throw new Error('Unsupported event')
  const ancestor = git(cwd, 'merge-base', '--all', base, head).trim()
  if (!sha(ancestor)) throw new Error('Ambiguous merge base')
  const changes = diff(cwd, ancestor, head)
  if (merge !== null) {
    const parents = git(cwd, 'rev-list', '--parents', '-1', merge).trim()
    if (parents !== [merge, base, head].join(' ') || !isDeepStrictEqual(changes, diff(cwd, base, merge)))
      throw new Error('PR and merge candidate differ')
  }
  return changes
}

if (import.meta.main) {
  let changes, result = everything
  let summary = 'unverified Git diff, running all checks'
  try {
    if (process.env.EVENT_NAME !== 'push' && git(process.cwd(), 'rev-parse', 'HEAD').trim() !== process.env.GITHUB_SHA)
      throw new Error('Unexpected checkout')
    changes = readChanges()
    result = classifyChanges(changes)
    summary = changes.length + ' changed paths'
  } catch {
    // No filenames, command output or other untrusted data in workflow commands.
  }
  const outputs = Object.entries(result).map(([key, value]) => key + '=' + (key === 'platforms' ? JSON.stringify(value) : value))
  console.log('CI scope (' + summary + '): ' + outputs.join(', '))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs.join('\n') + '\n')
  if (result.mode === 'planning') {
    const { checkPlanningChanges } = await import('./check-planning-docs.mjs')
    checkPlanningChanges(changes)
  }
}
