#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { defaultDataDirectory } from './data-directory.mjs'
import { mkdir, readFile } from 'node:fs/promises'
import { webDirectory } from './web-assets.mjs'
import { installedWindowsApp, windowsEntry } from './windows-installation.mjs'
import { realpathSync } from 'node:fs'
import { attachHost, exitAndObserve, hostConfigBinding, observeHost, observeHostSummary, persistentHostBinding, residentHttp } from './host-client.mjs'
import { inspectHostDomain, recoverHostDomain } from './host-domain.mjs'
import { serialize, errorEnvelope } from './protocol-envelope.mjs'
import { KernelError } from './errors.mjs'

const quickHelp = `ivoraige setup    Choose languages and a default service in a terminal
ivoraige text "The train is on time."    Translate text or read UTF-8 stdin
ivoraige web      Open a paired browser workbench
ivoraige help     Show all commands
`

const updateHelp = `ivoraige update [status|check|download|install] [--json]
ivoraige update install --silent [--json]  (current user only)
ivoraige update download-on|download-off|remind-on|remind-off
ivoraige update nextStart-on|nextStart-off|windows-on|windows-off
Only the Windows wizard installation has a managed update channel.
Install hands off to setup. Check the installed version after setup exits.
`

const setupHelp = `ivoraige setup [--store FILE]
Use an interactive terminal to choose languages and a default translation service.
Enter keeps a value. Use /back to return or /skip to leave. Review before saving.
A separate optional translation saves the sample and task locally.
For scripts use ivoraige settings or ivoraige settings --set JSON.
`

const recoveryHelp = `ivoraige plugins recover list|disable PACKAGE|enable PACKAGE [--store FILE] [--settings-dir DIR] [--json]
Close all hosts sharing these settings before changes. Use the full package name from the recovery list.
Only enable trusted packages. Enabling runs the plugin in a validation process.`

const usage = `ivoraige [--store FILE] [--url URL] [--pdf-config FILE] [--json] COMMAND [arguments] [options]
Commands: import, documents, units, unit, revisions, edit, accept, unaccept,
  text, translate, export, snapshots, artifacts, tasks, task, pause, resume, cancel, abandon,
  setup, settings, prompts, capabilities, plugins, components, call, web, serve, mcp, host, desktop, tray, update, help
Windows installer updates: ivoraige update --help
Choose languages and a default service in a terminal: ivoraige setup [--store FILE]
Translate text or UTF-8 stdin: ivoraige text "Hello" [--from en --to zh-CN] (saves text and tasks locally)
Open a paired browser workbench: ivoraige web [--data-dir DIR | --store FILE]
Run the host without opening a browser: ivoraige serve [--store FILE]
Optional Windows x64 entries: desktop|tray [--data-dir DIR] (supply --binary FILE outside an installation)
Internal operations: call OPERATION --set JSON
MCP: mcp --stdio [--store FILE] attaches an existing resident owner; HTTP MCP is off by default
Host: host observe|summary|state|drain|exit [--wait]|operation ID; host domain inspect|recover --mode copy --expected-diagnostic HASH --confirm
Plugins: plugins list | plugins install ID [--file ARCHIVE] [--confirm] | plugins disable|enable|remove|restore ID
Install also updates a managed plugin. Restore switches to its previous local version.
Use --confirm for a plugin that downloads its local runtime. Check its sources and terms in plugins list.
Use trusted packages only. For downloads, use this build's official source if available.
Otherwise supply the same --plugin-release TAG on the host and attaching CLI.
Plugin changes apply when the host fully exits. Use components task ID or components cancel ID.
Offline recovery: ${recoveryHelp}
Legacy components: status, catalog, install, local --path MANIFEST
Common options: --target-lang LANG, --json, --json-events, --no-wait, --url URL, --store FILE, --pdf-config FILE
Fill a document draft: translate DOC --target-lang LANG --mode careful --fill-missing [--retry-failed-from TASK [--units ID,...]]
Retry draft groups together: translate DOC --target-lang LANG --mode careful --fill-missing --retry-failed-tasks TASK,TASK,...
Read saved translations: units DOC --target-lang LANG --view current
Frozen task result: translate DOC --target-lang LANG --mode direct
Retry only failed segments: translate DOC --target-lang LANG --mode direct --retry-failed-from TASK
Export: --format md,json --content-mode source|current-translation|accepted-translation|direct-translation [--target-lang LANG]
Direct export: --translation-task ID or --snapshot ID
Import/export: --adapter ID selects a registered source/output adapter
Import: --parse-mode ID selects a mode offered by the source adapter
--url verifies the HTTP origin of the resident owner selected by --store; it is not a standalone remote connection.
CLI file paths (--path, --out, --file) are resolved against this process's working directory before owner invocation.
--json-events works only with a self-owned local kernel; attached tasks require polling.
`

function pluginRecovery(code) {
  switch (code) {
    case 'CONFLICT': return 'Close other hosts using this profile and retry the plugin change.'
    case 'DISK_FULL': return 'Free up disk space and retry the plugin change.'
    case 'WINDOWS_VC_RUNTIME_REQUIRED':
      return 'Install or repair Microsoft Visual C++ Redistributable (x64) from https://aka.ms/vc14/vc_redist.x64.exe, then retry. Windows may ask for administrator approval.'
    case 'PRECONDITION_FAILED':
    case 'COMPONENT_MISSING': return 'Check plugins list and use a compatible plugin package with its matching runtime.'
    case 'NOT_FOUND':
    case 'INVALID_ARGUMENT': return 'Check the package path and retry with a complete, trusted plugin package.'
    default: return 'Plugin change failed. Check plugins list before retrying.'
  }
}

// This path must work before AppBoot imports anything from the user's profile.
async function recoverPlugins([, action, name, ...extra], options, signal) {
  const { isProgramBundle } = await import('./plugin-location.mjs')
  const external = key => /^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(key) && !isProgramBundle(key)
  if (extra.length || Object.keys(options).some(key => !['json', 'store', 'settings-dir'].includes(key)) ||
      (action === 'list' ? name !== undefined : !['disable', 'enable'].includes(action) || !name || !external(name)))
    throw new KernelError('INVALID_ARGUMENT', recoveryHelp)
  const store = storePath(options)
  const directory = options['settings-dir'] ?? join(dirname(store), 'settings')
  const { recoverySource } = await import('./plugin-profile.mjs')
  const source = await recoverySource(directory)
  let managed
  try {
    const { managePlugins } = await import('./plugin-install.mjs')
    const result = await managePlugins({ action, directory: action === 'list' ? source : directory, storePath: store, name, signal,
      beforeChange: action === 'enable' ? profile => {
        if (profile.ivoraige?.deliveries?.[name]) {
          managed = new KernelError('PRECONDITION_FAILED',
            'Use plugins list and plugins enable ID to check the runtime of a managed plugin.')
          throw managed
        }
      } : undefined })
    // DSH can return a local file spec in the version field when a package is damaged.
    if (action === 'list') return { plugins: result.plugins.filter(row => external(row.name))
      .map(({ name, enabled, bundle }) => ({ name, enabled, bundle })) }
    return { name, enabled: action === 'enable', application: result.application }
  } catch (error) {
    if (error === managed || error.name === 'AbortError') throw error
    if (error.code === 'CONFLICT') throw new KernelError('CONFLICT', pluginRecovery('CONFLICT'))
    if (error.code === 'COMPONENT_MISSING' || error.code === 'ENOENT')
      throw new KernelError('COMPONENT_MISSING', 'Check the package name and files with plugins recover list.')
    // Validation failures may include plugin stderr, paths and configuration.
    throw new KernelError('PRECONDITION_FAILED', action === 'enable'
      ? 'Could not enable this plugin. Repair the package before retrying.'
      : 'Could not recover plugins. Check the settings directory and profile.')
  }
}

function parse(argv) {
  const positional = [], options = {}
  const boolean = new Set(['json', 'json-events', 'help', 'no-wait', 'wait', 'stdio', 'no-mcp', 'confirm', 'mcp-enabled', 'fill-missing'])
  if (argv[0] === 'update') boolean.add('silent')
  const known = new Set([...boolean, 'url', 'store', 'export-dir', 'settings-dir', 'pdf-config', 'host', 'port', 'static-dir',
    'path', 'file', 'plugin-release', 'format', 'adapter', 'parse-mode', 'source-id', 'external-ref', 'source-lang', 'title', 'target-lang', 'cursor',
    'limit', 'origin', 'filter', 'view', 'text', 'base-revision', 'expected-accepted', 'mode',
    'units', 'retry-failed-from', 'retry-failed-tasks', 'out', 'snapshot', 'translation-task', 'on-missing-accepted', 'state', 'kind', 'set', 'ref', 'value', 'token-env',
    'from', 'to', 'task', 'prompt', 'file-action', 'content-mode', 'registry-root', 'budget-ms', 'expected-generation', 'expected-diagnostic'])
  if (argv[0] === 'web') known.add('data-dir')
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--' && positional[0] === 'text') {
      positional.push(...argv.slice(i + 1))
      break
    }
    if (!token.startsWith('--')) { positional.push(token); continue }
    const name = token.slice(2)
    if (!known.has(name)) throw new KernelError('INVALID_ARGUMENT', `Unknown option --${name}`)
    if (boolean.has(name)) { options[name] = true; continue }
    if (!argv[i + 1] || argv[i + 1].startsWith('--'))
      throw new KernelError('INVALID_ARGUMENT', `Missing value for --${name}`)
    options[name] = argv[++i]
  }
  return { positional, options }
}
function required(value, label) {
  if (!value) throw new KernelError('INVALID_ARGUMENT', `Missing ${label}`)
  return value
}
const segment = value => encodeURIComponent(value)
function route(command, args, o) {
  const docId = args[0], unitId = args[0], taskId = args[0]
  const targetLang = o['target-lang']
  const paging = { cursor: o.cursor, limit: o.limit === undefined ? undefined : Number(o.limit) }
  switch (command) {
    case 'call': {
      const operation = required(args[0], 'operation ID')
      const input = parseSettingsJson(o.set ?? '{}')
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new KernelError('INVALID_ARGUMENT', '--set must contain a JSON object')
      return [operation, input, 'POST', `/api/operations/${encodeURIComponent(operation)}`]
    }
    case 'plugins': {
      const [action = 'list', id] = args
      if (args.length > (action === 'list' ? 1 : 2) || o.path || o.set || o.file && (action !== 'install' || !o.file.trim()))
        throw new KernelError('INVALID_ARGUMENT', 'Use plugins install ID --file TAR_OR_MANIFEST for a local package')
      if (action === 'list') return ['pluginList', {}, 'GET', '/api/plugins']
      if (!['install', 'disable', 'enable', 'remove', 'restore'].includes(action))
        throw new KernelError('INVALID_ARGUMENT', 'Unknown plugins command')
      return ['pluginChange', { id: required(id?.trim(), 'plugin ID'), action,
        path: o.file ? resolve(o.file) : undefined, confirm: o.confirm }, 'POST', '/api/plugins/change']
    }
    case 'components': {
      switch (args[0] ?? 'status') {
        case 'status': return ['componentStatus', {}, 'GET', '/api/components']
        case 'catalog': return ['componentCatalog', {}, 'POST', '/api/components/catalog']
        case 'install': return ['componentInstall', { id: 'babeldoc' }, 'POST', '/api/components/install']
        case 'local': return ['componentLocal', { path: resolve(required(o.path, '--path manifest')) }, 'POST', '/api/components/local']
        case 'task': return ['componentTask', { taskId: required(args[1], 'component task ID') }, 'GET', `/api/components/tasks/${segment(args[1])}`]
        case 'cancel': return ['componentCancel', { taskId: required(args[1], 'component task ID') }, 'POST', `/api/components/tasks/${segment(args[1])}/cancel`]
        default: throw new KernelError('INVALID_ARGUMENT', 'Unknown components command')
      }
    }
    case 'prompts': {
      const action = args[0] ?? 'list'
      const input = o.set ? parseSettingsJson(o.set) : {}
      const names = { list: 'getPromptLibrary', copy: 'copyPrompt', update: 'updatePrompt',
        bind: 'bindPrompt', restore: 'restorePrompt', resolve: 'resolvePrompt' }
      if (!names[action]) throw new KernelError('INVALID_ARGUMENT', 'Unknown prompts command')
      return [names[action], input, 'POST', `/api/operations/${names[action]}`]
    }
    case 'import': return ['importDocument', { path: resolve(o.path ?? required(args[0], 'file path')),
      format: o.format, adapterId: o.adapter, parseMode: o['parse-mode'], sourceId: o['source-id'] ?? `path:${o.path ?? args[0]}`, externalRef: o['external-ref'],
      language: required(o['source-lang'], '--source-lang'), title: o.title, origin: 'cli' }, 'POST', '/api/documents/import']
    case 'documents': return args[0] ? ['getDocument', { docId }, 'GET', `/api/documents/${segment(docId)}`] :
      ['listDocuments', { ...paging, origin: o.origin, format: o.format }, 'GET', '/api/documents']
    case 'units': return ['listUnits', { docId: required(docId, 'document ID'), targetLang: required(targetLang, '--target-lang'),
      filter: o.filter, view: o.view, ...paging }, 'GET', `/api/documents/${segment(docId)}/units`]
    case 'unit': return ['getUnit', { unitId: required(unitId, 'unit ID'), targetLang: required(targetLang, '--target-lang') },
      'GET', `/api/units/${segment(unitId)}`]
    case 'revisions': return ['listRevisions', { unitId: required(unitId, 'unit ID'), targetLang: required(targetLang, '--target-lang'), ...paging },
      'GET', `/api/units/${segment(unitId)}/revisions`]
    case 'edit': return ['writeRevision', { unitId: required(unitId, 'unit ID'), targetLang: required(targetLang, '--target-lang'),
      text: required(o.text, '--text'), baseRevisionId: o['base-revision'] ?? null }, 'PATCH', `/api/units/${segment(unitId)}`]
    case 'accept': return ['acceptRevision', { revisionId: required(args[0], 'revision ID'),
      expectedAcceptedRevisionId: o['expected-accepted'] ?? null }, 'POST', `/api/revisions/${segment(args[0])}/accept`]
    case 'unaccept': return ['unaccept', { unitId: required(unitId, 'unit ID'), targetLang: required(targetLang, '--target-lang'),
      expectedAcceptedRevisionId: o['expected-accepted'] ?? null }, 'POST', `/api/units/${segment(unitId)}/unaccept`]
    case 'translate': return ['translate', { docId: required(docId, 'document ID'), targetLang: required(targetLang, '--target-lang'),
      mode: o.mode, fillMissing: o['fill-missing'], retryFailedFrom: o['retry-failed-from'],
      retryFailedTaskIds: o['retry-failed-tasks']?.split(','), unitIds: o.units?.split(','), promptTemplateId: o.prompt }, 'POST', `/api/documents/${segment(docId)}/translate`]
    case 'export': {
      const formats = required(o.format, '--format').split(',')
      if ((o.out || o.adapter) && formats.length !== 1)
        throw new KernelError('INVALID_ARGUMENT', '--out and --adapter require exactly one --format')
      return ['exportDocument', { docId: required(docId, 'document ID'),
      contentMode: o['content-mode'],
      targetLang: o['content-mode'] === 'source' ? targetLang : required(targetLang, '--target-lang'),
      outputs: formats.map(format => ({ format, ...(o.adapter ? { adapterId: o.adapter } : {}),
        ...(o.out ? { out: resolve(o.out) } : {}) })),
      snapshotId: o.snapshot, translationTaskId: o['translation-task'], onMissingAccepted: o['on-missing-accepted'] }, 'POST', `/api/documents/${segment(docId)}/export`]
    }
    case 'snapshots': return args[1] === 'delete' ? ['deleteSnapshot',
      { docId: required(docId, 'document ID'), snapshotId: required(args[2], 'snapshot ID') },
      'DELETE', `/api/documents/${segment(docId)}/snapshots/${segment(args[2])}`] : args[1] ? ['getSnapshot', { docId: required(docId, 'document ID'), snapshotId: args[1] },
      'GET', `/api/documents/${segment(docId)}/snapshots/${segment(args[1])}`] :
      ['listSnapshots', { docId: required(docId, 'document ID'), targetLang, ...paging }, 'GET', `/api/documents/${segment(docId)}/snapshots`]
    case 'artifacts': return args[1] === 'delete' ? ['deleteArtifact',
      { docId: required(docId, 'document ID'), artifactId: required(args[2], 'artifact ID'), fileAction: o['file-action'] },
      'DELETE', `/api/documents/${segment(docId)}/artifacts/${segment(args[2])}`] : args[1] === 'cleanup' ?
      ['listArtifactCleanup', { docId: required(docId, 'document ID'), ...paging }, 'GET',
        `/api/documents/${segment(docId)}/artifact-cleanup`] :
      ['listArtifacts', { docId: required(docId, 'document ID'), ...paging }, 'GET', `/api/documents/${segment(docId)}/artifacts`]
    case 'tasks': return ['listTasks', { ...paging, state: o.state, kind: o.kind }, 'GET', '/api/tasks']
    case 'task': return ['getTask', { taskId: required(taskId, 'task ID') }, 'GET', `/api/tasks/${segment(taskId)}`]
    case 'pause': case 'resume': case 'cancel': case 'abandon': return [`${command}Task`, { taskId: required(taskId, 'task ID') },
      'POST', `/api/tasks/${segment(taskId)}/${command}`]
    case 'settings': return args[0] === 'credential' ? ['setCredential',
      { ref: required(o.ref, '--ref'), value: required(o.value, '--value') }, 'PUT', '/api/settings/credentials'] :
      o.set ? ['updateSettings', parseSettingsJson(o.set), 'PATCH', '/api/settings/modelconfig'] :
      ['getSettings', {}, 'GET', '/api/settings/modelconfig']
    case 'capabilities': return ['capabilities', {}, 'GET', '/api/capabilities']
    default: throw new KernelError('INVALID_ARGUMENT', `Unknown command: ${command}`)
  }
}

function parseSettingsJson(value) {
  let parsed
  try { parsed = JSON.parse(value) }
  catch { throw new KernelError('INVALID_ARGUMENT', '--set must contain valid JSON') }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new KernelError('INVALID_ARGUMENT', '--set must contain a JSON object')
  return parsed
}
function clean(value) { return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) }
function storePath(options) {
  if (options.store ?? process.env.IVORAIGE_STORE) return options.store ?? process.env.IVORAIGE_STORE
  return join(defaultDataDirectory(), 'store.sqlite')
}
// Relative filesystem paths in the optional PDF config are based on the config file.
// Bare command names (for example "python") remain available through PATH.
export async function readPdfConfig(path) {
  if (!path) return undefined
  let config
  try { config = JSON.parse(await readFile(path, 'utf8')) }
  catch (error) { throw new KernelError('INVALID_ARGUMENT', `Cannot read PDF config: ${error.message}`) }
  if (!config || Array.isArray(config) || typeof config !== 'object' ||
      typeof config.command !== 'string' || !config.command.trim() ||
      (config.args !== undefined && (!Array.isArray(config.args) || !config.args.every(value => typeof value === 'string'))) ||
      (config.modelDirs !== undefined && (!config.modelDirs || Array.isArray(config.modelDirs) ||
        typeof config.modelDirs !== 'object' || !Object.values(config.modelDirs).every(value => typeof value === 'string'))) ||
      (config.options !== undefined && (!config.options || Array.isArray(config.options) || typeof config.options !== 'object')) ||
      (config.timeoutMs !== undefined && (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs <= 0)))
    throw new KernelError('INVALID_ARGUMENT', 'Invalid PDF config; expected command, optional args, modelDirs, options and timeoutMs')
  const base = dirname(resolve(path))
  const pathLike = value => value.startsWith('.') || value.includes('/') || value.includes('\\')
  return { ...config,
    command: pathLike(config.command) ? resolve(base, config.command) : config.command,
    ...(config.args ? { args: config.args.map(value => value.startsWith('./') || value.startsWith('../') ||
      value.startsWith('.\\') || value.startsWith('..\\') ? resolve(base, value) : value) } : {}),
    ...(config.modelDirs ? { modelDirs: Object.fromEntries(Object.entries(config.modelDirs)
      .map(([name, value]) => [name, resolve(base, value)])) } : {}) }
}
const appRoot = resolve(import.meta.dirname, '..')
async function waitForTask(invoke, taskId) {
  while (true) {
    const body = await invoke('getTask', { taskId }, 'GET', `/api/tasks/${segment(taskId)}`)
    const task = body.task
    if (!task) return body
    if (['succeeded', 'failed', 'canceled', 'abandoned', 'paused'].includes(task.state)) return body
    await new Promise(resolveWait => setTimeout(resolveWait, 200))
  }
}

async function observeEvents(app, stdout) {
  let taskId
  let terminal = false
  let wakeTerminal
  const buffer = []
  const handle = event => {
    if (!taskId) { buffer.push(event); return }
    if (event?.data?.taskId === taskId) {
      stdout.write(`${serialize(event)}\n`)
      if (['task.succeeded', 'task.failed', 'task.canceled', 'task.abandoned', 'task.paused'].includes(event.type)) {
        terminal = true; wakeTerminal?.()
      }
    }
  }
  const waitForTerminal = () => terminal ? Promise.resolve() : new Promise(resolveWait => {
    const timer = setTimeout(resolveWait, 1000)
    wakeTerminal = () => { clearTimeout(timer); resolveWait() }
  })
  const unsubscribe = app.operations.subscribe(handle)
  return { setTaskId(id) { taskId = id; buffer.splice(0).forEach(handle) }, waitForTerminal, close: unsubscribe }
}

export async function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr,
  app: suppliedApp, signal, opener, stdin = process.stdin } = {}) {
  let app = suppliedApp, server, observer, mcpStdio = false, stop
  const controller = new AbortController()
  const onSignal = () => { controller.abort(); stop?.() }
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  try {
    if (argv[0] === 'desktop' || argv[0] === 'tray') {
      if (suppliedApp) throw new KernelError('INVALID_ARGUMENT', 'Launch an optional entry outside the supplied host')
      try {
        requestSignal.throwIfAborted()
        const run = argv[0] === 'desktop' ? (await import('../scripts/desktop.mjs')).runDesktop
          : (await import('../scripts/tray.mjs')).runTray
        requestSignal.throwIfAborted()
        return await run(argv.slice(1), { stdout, signal: requestSignal })
      } catch (error) {
        if (requestSignal.aborted && Object.is(error, requestSignal.reason))
          throw new KernelError('CONFLICT', 'Request canceled', { reason: 'request-cancelled' })
        if (error instanceof KernelError) throw error
        throw new KernelError('INVALID_ARGUMENT', error.message)
      }
    }
    const { positional, options: o } = parse(argv)
    if (!positional.length && !o.help) { stdout.write(quickHelp); return 0 }
    const command = positional.shift() ?? 'help'
    if (o.file && command !== 'plugins') throw new KernelError('INVALID_ARGUMENT', '--file requires plugins install')
    const releaseTag = o['plugin-release']
    if (releaseTag && !/^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,127}$/.test(releaseTag))
      throw new KernelError('INVALID_ARGUMENT', 'Invalid plugin release tag')
    if (command === 'desktop' || command === 'tray')
      throw new KernelError('INVALID_ARGUMENT', 'Put the entry name first and select its directory with --data-dir')
    mcpStdio = command === 'mcp' && !!o.stdio
    if (o.wait && (command !== 'host' || positional[0] !== 'exit' || o['no-wait']))
      throw new KernelError('INVALID_ARGUMENT', '--wait is only supported by host exit')
    if (o.stdio && command !== 'mcp') throw new KernelError('INVALID_ARGUMENT', '--stdio is only supported by mcp')
    if (command === 'update') {
      if (o.help) { stdout.write(updateHelp); return 0 }
      const action = positional[0] ?? 'status'
      if (positional.length > 1 || suppliedApp || Object.keys(o).some(key => !['json', 'silent'].includes(key)) ||
          (o.silent && action !== 'install') ||
          !/^(status|check|download|install|(download|remind|nextStart|windows)-(on|off))$/.test(action))
        throw new KernelError('INVALID_ARGUMENT', updateHelp.trimEnd())
      const installation = await installedWindowsApp(appRoot)
      if (!installation) throw new KernelError('COMPONENT_MISSING', 'Managed updates require a Windows installation.')
      const { openWindowsUpdates } = await import('./windows-updates.mjs')
      const channel = await openWindowsUpdates({ installation, dataDir: defaultDataDirectory() })
      const info = await channel.run(action, { silent: !!o.silent, signal: requestSignal })
      stdout.write(o.json ? serialize(info) + '\n' :
        `ivoraige ${info.current} · ${info.handedOff ? 'setup started' : info.busy ? 'busy' : info.error ? 'update failed' : info.phase}` +
        (info.version ? ' · ' + info.version : '') + '\n')
      return info.error || info.busy ? 1 : 0
    }
    if (command === 'setup') {
      if (o.help) { stdout.write(setupHelp); return 0 }
      if (positional.length || !stdin.isTTY || !stderr.isTTY || typeof stdin.setRawMode !== 'function' ||
          Object.keys(o).some(key => !['store', 'registry-root', 'settings-dir', 'plugin-release'].includes(key)))
        throw new KernelError('INVALID_ARGUMENT', setupHelp.trimEnd())
    }
    if (command === 'text' && o.help) { stdout.write((await import('./cli-text.mjs')).textUsage); return 0 }
    if (command !== 'text' && (o.from || o.to || o.task))
      throw new KernelError('INVALID_ARGUMENT', '--from, --to and --task are only supported by text')
    if (command === 'help' || o.help) { stdout.write(usage); return 0 }
    if (o['data-dir'] && command !== 'web')
      throw new KernelError('INVALID_ARGUMENT', 'Use --store FILE for this command')
    if (command === 'web' && (suppliedApp || positional.length || o.store && o['data-dir'] ||
        Object.keys(o).some(key => !['data-dir', 'store', 'registry-root', 'plugin-release'].includes(key))))
      throw new KernelError('INVALID_ARGUMENT', 'Use ivoraige web [--data-dir DIR | --store FILE]')
    if (o.url && !o.store)
      throw new KernelError('INVALID_ARGUMENT', '--url requires an explicit --store to select the resident owner')
    if (suppliedApp && (['serve', 'mcp'].includes(command) ||
        ['url', 'store', 'settings-dir', 'export-dir', 'pdf-config', 'plugin-release'].some(key => o[key] !== undefined)))
      throw new KernelError('INVALID_ARGUMENT', 'A supplied host owns its configuration; use business commands without host options')
    if (command !== 'mcp') {
      process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal)
    }
    if (command === 'plugins' && positional[0] === 'recover') {
      if (suppliedApp) throw new KernelError('INVALID_ARGUMENT', recoveryHelp)
      const result = await recoverPlugins(positional, o, requestSignal)
      stdout.write(serialize(result) + '\n')
      return 0
    }
    if (command === 'web') {
      const store = resolve(o['data-dir'] ? join(o['data-dir'], 'store.sqlite') : storePath(o))
      const { launch } = await import('./web-launch.mjs')
      requestSignal.throwIfAborted()
      const running = await launch({ appRoot, store, dataDir: dirname(store), registryRoot: o['registry-root'],
        components: releaseTag ? { releaseTag } : undefined, shell: true, opener, stderr })
      stdout.write(running.url + '\n')
      // The browser still needs the short-lived page after an attaching
      // process exits. It owns neither the resident host nor its lifecycle.
      if (running.reused) return running.openFailed ? 4 : 0
      try {
        await Promise.race([running.whenClosed, new Promise(done => {
          stop = done
          requestSignal.addEventListener('abort', done, { once: true })
          if (requestSignal.aborted) done()
        })])
      } finally { await running.close() }
      return running.openFailed ? 4 : 0
    }
    if (command === 'mcp' && (!o.stdio || o.url))
      throw new KernelError('INVALID_ARGUMENT', 'Use mcp --stdio to attach a resident local owner; run launch or serve first')
    const localOptions = async () => {
      const store = storePath(o)
      await mkdir(dirname(store), { recursive: true })
      return { store, exportDir: o['export-dir'], registryRoot: o['registry-root'],
        components: { directory: join(dirname(resolve(store)), 'components'), releaseTag },
        settingsDir: o['settings-dir'] ?? join(dirname(store), 'settings'), pdf: await readPdfConfig(o['pdf-config']) }
    }
    if (command === 'host') {
      if (o.url || suppliedApp) throw new KernelError('INVALID_ARGUMENT', 'Host control requires a local store selection')
      const store = storePath(o), registryRoot = o['registry-root']
      if (positional[0] === 'domain') {
        let result
        if (positional[1] === 'inspect') result = await inspectHostDomain({ store, registryRoot })
        else if (positional[1] === 'recover') {
          const ownerConfigBinding = persistentHostBinding(await hostConfigBinding(await localOptions()))
          result = await recoverHostDomain({ store, registryRoot,
            mode: o.mode, expectedDiagnostic: o['expected-diagnostic'], confirm: o.confirm === true,
            ownerConfigBinding })
        }
        else throw new KernelError('INVALID_ARGUMENT', 'Use host domain inspect or recover')
        stdout.write(`${serialize(result)}\n`)
        return 0
      }
      if (['observe', 'summary'].includes(positional[0])) {
        const query = positional[0] === 'summary' ? observeHostSummary : observeHost
        const observation = await query({ store, registryRoot, signal: requestSignal })
        stdout.write(`${serialize({ apiVersion: '2.0', observation })}\n`)
        return observation.status === 'unknown' ? 3 : 0
      }
      if (positional[0] === 'exit' && o.wait) {
        const result = await exitAndObserve({ store, registryRoot, signal: requestSignal,
          expectedGeneration: o['expected-generation'],
          budgetMs: o['budget-ms'] === undefined ? 15_000 : Number(o['budget-ms']) })
        stdout.write(`${serialize({ apiVersion: '2.0', interfaceVersion: 'HostControl@1', minor: 0, ...result })}\n`)
        return result.exitObservation.observation === 'stopped' && result.exitObservation.cleanupOutcome === 'confirmed'
          ? 0 : requestSignal.aborted ? 5 : 3
      }
      app = await attachHost({ store, registryRoot, signal: requestSignal })
      if (o['expected-generation'] && o['expected-generation'] !== app.generation)
        throw new KernelError('CONFLICT', 'Host generation changed', { reason: 'stale-generation' })
      const action = positional[0] ?? 'state'
      if (!['state', 'drain', 'exit', 'operation'].includes(action))
        throw new KernelError('INVALID_ARGUMENT', 'Unknown host action')
      const input = action === 'operation' ? { operationId: required(positional[1], 'operation ID') } :
        ['drain', 'exit'].includes(action) ? { budgetMs: o['budget-ms'] === undefined ? 15000 : Number(o['budget-ms']) } : {}
      const result = action === 'state' ? app.attached.state :
        await app.client.request(action, input, { signal: requestSignal })
      stdout.write(`${serialize({ apiVersion: '2.0', interfaceVersion: 'HostControl@1', minor: 0,
        ...(action === 'state' ? { state: result } : action === 'operation' ? { operation: result } : result) })}\n`)
      return 0 // Accepted is not a process-exit observation.
    }
    if (command === 'serve' || command === 'mcp') {
      if (o.url) throw new KernelError('INVALID_ARGUMENT', 'serve requires a local store')
      if (command === 'mcp') {
        try {
          app = await attachHost({ store: storePath(o), registryRoot: o['registry-root'], signal: requestSignal })
          const { runMcpOwnerStdio } = await import('./mcp.mjs')
          await runMcpOwnerStdio(app.client, { stdin, stdout })
        } catch (error) {
          if (['owner-absent', 'owner-unreachable', 'temporary-owner'].includes(error.details?.reason) ||
              ['ENOENT', 'ECONNREFUSED'].includes(error.code))
            stderr.write('Start the resident host from the tray or run ivoraige serve with the same --store, then reconnect.\n')
          if (error.code === 'COMPONENT_MISSING')
            stderr.write('Use a resident host with MCP enabled and reconnect with the same --store.\n')
          throw error
        }
        return 0
      }
      const installed = await installedWindowsApp(appRoot)
      if (o['static-dir']) windowsEntry(installed, 'web')
      const browser = !installed || installed.entries.web
      const { startHost } = await import('./app.mjs')
      app = await startHost(await localOptions())
      if (app.reused) {
        const info = await residentHttp(app.client, { signal: requestSignal })
        if (!info.url) throw new KernelError('CONFLICT', 'Resident owner has no HTTP view', { reason: 'owner-http-unavailable' })
        if (browser) stderr.write('Run ivoraige web with the same --store to open a paired workbench.\n')
        stdout.write(`${info.url}\n`)
        return 0
      }
      const staticDir = browser || installed.entries.desktop ? o['static-dir'] ?? await webDirectory(appRoot) : undefined
      const { serve } = await import('./http.mjs')
      const updates = installed ? await (await import('./windows-updates.mjs'))
        .openWindowsUpdates({ installation: installed, dataDir: dirname(resolve(storePath(o))) })
        .catch(() => undefined) : undefined
      server = await serve(app, { updates, host: o.host ?? '127.0.0.1', port: o.port ? Number(o.port) : 8787,
        mcp: !!o['mcp-enabled'] && !o['no-mcp'], staticDir })
      stdout.write(`${server.url}\n`)
      if (browser) stderr.write('Owner access is required. Run ivoraige web with the same --store to open a paired workbench.\n')
      await Promise.race([app.host.whenClosed, new Promise(resolveStop => {
        stop = resolveStop
        requestSignal.addEventListener('abort', stop, { once: true })
        if (requestSignal.aborted) stop()
      })])
      return 0
    }
    const textCommand = command === 'text' ? await import('./cli-text.mjs') : null
    const input = textCommand ? await textCommand.readText(positional, o, stdin, requestSignal) : null
    const [name, params, method, path] = textCommand || command === 'setup' ? [] : route(command, positional, o)
    let remote = app?.reused === true
    if (o.url && o['pdf-config']) throw new KernelError('INVALID_ARGUMENT', '--pdf-config only applies to a local kernel')
    const pluginChange = command === 'plugins' && name === 'pluginChange'
    const startsComponent = pluginChange || command === 'components' && ['install', 'local'].includes(positional[0])
    const startsTask = ['translate', 'export', 'import', 'resume'].includes(command) || startsComponent
    if (startsComponent && o['json-events']) throw new KernelError('INVALID_ARGUMENT', 'Component installation uses task polling; use components task ID')
    if (o['json-events'] && o['no-wait'] && startsTask)
      throw new KernelError('INVALID_ARGUMENT', '--json-events cannot be combined with --no-wait')
    if (!suppliedApp) {
      const options = await localOptions()
      try { app = await attachHost({ store: options.store, registryRoot: options.registryRoot,
        binding: await hostConfigBinding(options), signal: requestSignal }) }
      catch (error) {
        if (o.url && (['owner-absent', 'owner-unreachable'].includes(error.details?.reason) ||
            ['ENOENT', 'ECONNREFUSED'].includes(error.code)))
          throw new KernelError('PRECONDITION_FAILED',
            '--url requires a resident owner for the selected --store; run launch or serve first',
            { reason: 'owner-required' })
        if (o.url || !['owner-absent', 'owner-unreachable', 'temporary-owner'].includes(error.details?.reason) &&
            !['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error
        const { createApp } = await import('./app.mjs')
        app = await createApp(options)
      }
      remote = app.reused === true
      if (o.url) {
        const info = await app.client.request('transportInfo')
        if (new URL(o.url).origin !== new URL(info.url).origin)
          throw new KernelError('UNAUTHORIZED', 'URL does not match the selected local owner')
      }
    }
    if (!remote && o['no-wait'] && startsTask)
      throw new KernelError('INVALID_ARGUMENT', '--no-wait requires a resident host; run launch or serve first')
    if (!app.cli) throw new KernelError('COMPONENT_MISSING', 'CLI entry is not enabled')
    if (command === 'call' && !remote && !suppliedApp) {
      const operation = app.operationCatalog.get(name)
      if (operation.longRunning || operation.cancellable === 'task')
        throw new KernelError('INVALID_ARGUMENT',
          'Local call cannot own a background task; use its waiting CLI alias or a resident owner selected by --store')
    }
    const invoke = (operation, p) => app.cli.invoke(operation, clean(p), { signal: requestSignal })
    if (command === 'setup') {
      const { runSetup } = await import('./cli-setup.mjs')
      return await runSetup(invoke, { stdin, stdout, stderr, signal: requestSignal, store: o.store,
        directory: dirname(resolve(storePath(o))), settingsDir: o['settings-dir'] && resolve(o['settings-dir']) })
    }
    if (textCommand) return await textCommand.printText(invoke, input, { stdout, stderr, signal: requestSignal, store: o.store, attached: remote })
    if (o['json-events'] && startsTask) {
      if (remote) throw new KernelError('PRECONDITION_FAILED', 'Attached CLI task events are unavailable; use task polling')
      observer = await observeEvents(app, stdout)
    }
    if (command === 'plugins' && name === 'pluginList' && !remote && !suppliedApp)
      await app.parse?.probeComponents()
    const result = await invoke(name, params, method, path)
    if (command === 'call') { stdout.write(`${serialize(result)}\n`); return 0 }
    if (startsComponent) {
      stdout.write(`${serialize(result)}\n`)
      if (o['no-wait']) return 0
      while (true) {
        const state = await invoke('componentTask', { taskId: result.taskId }, 'GET', `/api/components/tasks/${segment(result.taskId)}`)
        if (!['queued', 'running', 'stopping'].includes(state.task.state)) {
          if (pluginChange && state.task.state === 'completed') {
            if (!remote && !suppliedApp) {
              // A one-shot CLI owns a profile read lease until shutdown.
              const owner = app
              app = undefined
              await owner.dispose()
              const activation = owner.components.activationResult
              if (!activation || activation.id !== params.id || activation.action !== params.action)
                throw new KernelError('PRECONDITION_FAILED', 'Plugin change could not be confirmed. Check plugins list.')
              stdout.write(`${serialize({ ...state, activationResult: activation })}\n`)
              if (!activation.applied) stderr.write(pluginRecovery(activation.code) + '\n')
              return activation.applied ? 0 : 4
            }
            if (!o.json) stderr.write('Plugin change prepared. Fully exit the host and reopen it to apply.\n')
          }
          if (pluginChange && state.task.state === 'failed') stderr.write(pluginRecovery(state.task.errorCode) + '\n')
          stdout.write(`${serialize(state)}\n`)
          return state.task.state === 'completed' ? 0 : state.task.state === 'killed' ? 5 : 4
        }
        await new Promise(done => setTimeout(done, 250))
      }
    }
    // resumeTask returns a task view. A one-shot owner must stay alive to
    // run it, while an attached host already owns the resumed task.
    const taskId = command === 'resume' && !remote ? result.task.id : result.taskId
    observer?.setTaskId(taskId)
    const pendingImport = command === 'import' && taskId && !result.document
    if (o['json-events'] && taskId) {
      const final = await waitForTask(invoke, taskId)
      await observer?.waitForTerminal()
      if (final.task?.state === 'canceled') return 5
      if (final.task?.state === 'failed') return 4
    } else if (pendingImport && !o['no-wait']) {
      const final = await waitForTask(invoke, taskId)
      stdout.write(`${serialize(final.task?.state === 'succeeded' ?
        { ...result, ...final.task.result } : { ...result, task: final.task })}\n`)
      if (final.task?.state === 'canceled') return 5
      if (final.task?.state === 'failed') return 4
    } else {
      stdout.write(`${serialize(result)}\n`)
      if (taskId && !o['no-wait']) {
        const final = await waitForTask(invoke, taskId)
        if (final.task?.state === 'canceled') return 5
        if (final.task?.state === 'failed') return 4
      }
    }
    return 0
  } catch (error) {
    if (error.name === 'AbortError') error = new KernelError('UPSTREAM_FAILURE', 'Request canceled', { canceled: true })
    const mapped = errorEnvelope(error)
    if (mapped.body.error.code === 'COMPONENT_MISSING' && mapped.body.error.details.reason === 'output-adapter-missing')
      mapped.body.error.message = 'Enable or reinstall the matching plugin, restart ivoraige, and retry the export.'
    const flags = argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv
    if (flags.includes('--json') && !mcpStdio) stdout.write(`${serialize(mapped.body)}\n`)
    stderr.write(`${mapped.body.error.message}\n`)
    return error.details?.reason === 'request-cancelled' ? 5 : mapped.exitCode
  } finally {
    process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal)
    if (stop) requestSignal.removeEventListener('abort', stop)
    let failure
    try { observer?.close() } catch (error) { failure = error }
    try { if (!suppliedApp) await app?.dispose() } catch (error) { failure ??= error }
    if (failure) throw failure
  }
}

function invokedAsCli() {
  if (!process.argv[1]) return false
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])) }
  catch { return false }
}

if (invokedAsCli())
  process.exitCode = await runCli()
