import { preferenceCommand } from './desktop-preferences.mjs'
import { createServer } from 'node:http'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { KernelError } from './errors.mjs'
import { serialize, errorEnvelope } from './protocol.mjs'
import { Service } from '../dist/dsh.mjs'
import { resourcePolicy } from './resource-policy.mjs'
import { validateHostRequest } from './host-transport.mjs'

const id = '([^/]+)'
const routes = [
  ['GET', /^\/api\/plugins$/, 'pluginList'],
  ['GET', /^\/api\/components$/, 'componentStatus'],
  ['POST', /^\/api\/components\/catalog$/, 'componentCatalog'],
  ['POST', /^\/api\/components\/install$/, 'componentInstall'],
  ['GET', new RegExp(`^/api/components/tasks/${id}$`), 'componentTask', ['taskId']],
  ['POST', new RegExp(`^/api/components/tasks/${id}/cancel$`), 'componentCancel', ['taskId']],
  ['POST', /^\/api\/documents\/import$/, 'importDocument'],
  ['POST', /^\/api\/projects$/, 'createProject'],
  ['GET', /^\/api\/projects$/, 'listProjects'],
  ['GET', new RegExp(`^/api/projects/${id}$`), 'getProject', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/documents$`), 'listProjectDocuments', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/tasks$`), 'listProjectTasks', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/tasks/${id}$`), 'getProjectTask', ['projectId', 'taskId']],
  ['POST', new RegExp(`^/api/projects/${id}/documents$`), 'addProjectDocument', ['projectId']],
  ['GET', /^\/api\/term-libraries$/, 'listProjectTermLibraries'],
  ['POST', /^\/api\/term-libraries$/, 'saveProjectTermLibrary'],
  ['GET', new RegExp(`^/api/term-libraries/${id}$`), 'getProjectTermLibrary', ['libraryId']],
  ['PATCH', new RegExp(`^/api/term-libraries/${id}$`), 'saveProjectTermLibrary', ['libraryId']],
  ['GET', new RegExp(`^/api/projects/${id}/terms$`), 'getProjectTerms', ['projectId']],
  ['PATCH', new RegExp(`^/api/projects/${id}/terms$`), 'updateProjectTerms', ['projectId']],
  ['POST', new RegExp(`^/api/projects/${id}/term-candidates$`), 'buildProjectTermCandidates', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/pdf-tools$`), 'getProjectPdfTools', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/documents/${id}/pdf-tools/inspect$`), 'inspectProjectPdf', ['projectId', 'docId']],
  ['POST', new RegExp(`^/api/projects/${id}/documents/${id}/pdf-tools/suggest-bookmarks$`), 'suggestProjectPdfBookmarks', ['projectId', 'docId']],
  ['POST', new RegExp(`^/api/projects/${id}/documents/${id}/pdf-tools$`), 'runProjectPdfTool', ['projectId', 'docId']],
  ['GET', new RegExp(`^/api/projects/${id}/workflow-templates$`), 'listProjectWorkflowTemplates', ['projectId']],
  ['POST', new RegExp(`^/api/projects/${id}/workflow-templates$`), 'saveProjectWorkflowTemplate', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/workflow-templates/${id}$`), 'getProjectWorkflowTemplate', ['projectId', 'templateId']],
  ['POST', new RegExp(`^/api/projects/${id}/workflow-templates/${id}/instantiate$`), 'instantiateProjectWorkflowTemplate', ['projectId', 'templateId']],
  ['GET', new RegExp(`^/api/projects/${id}/workflow-capabilities$`), 'listProjectWorkflowCapabilities', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/workflows$`), 'listProjectWorkflows', ['projectId']],
  ['POST', new RegExp(`^/api/projects/${id}/workflows$`), 'saveProjectWorkflow', ['projectId']],
  ['POST', new RegExp(`^/api/projects/${id}/workflows/plan$`), 'planProjectWorkflow', ['projectId']],
  ['GET', new RegExp(`^/api/projects/${id}/workflows/${id}$`), 'getProjectWorkflow', ['projectId', 'workflowId']],
  ['PATCH', new RegExp(`^/api/projects/${id}/workflows/${id}$`), 'saveProjectWorkflow', ['projectId', 'workflowId']],
  ['POST', new RegExp(`^/api/projects/${id}/workflows/${id}/plan$`), 'planProjectWorkflow', ['projectId', 'workflowId']],
  ['POST', new RegExp(`^/api/projects/${id}/workflows/${id}/runs$`), 'startProjectWorkflowRun', ['projectId', 'workflowId']],
  ['GET', new RegExp(`^/api/projects/${id}/runs/${id}$`), 'getProjectWorkflowRun', ['projectId', 'runId']],
  ['POST', new RegExp(`^/api/projects/${id}/runs/${id}/resume$`), 'resumeProjectWorkflowRun', ['projectId', 'runId']],
  ['POST', new RegExp(`^/api/projects/${id}/runs/${id}/cancel$`), 'cancelProjectWorkflowRun', ['projectId', 'runId']],
  ['POST', new RegExp(`^/api/projects/${id}/runs/${id}/retry$`), 'retryProjectWorkflowStep', ['projectId', 'runId']],
  ['POST', new RegExp(`^/api/projects/${id}/runs/${id}/decide$`), 'decideProjectWorkflowStep', ['projectId', 'runId']],
  ['GET', /^\/api\/documents$/, 'listDocuments'],
  ['GET', new RegExp(`^/api/documents/${id}$`), 'getDocument', ['docId']],
  ['GET', new RegExp(`^/api/documents/${id}/units$`), 'listUnits', ['docId']],
  ['GET', new RegExp(`^/api/documents/${id}/direct-translations/${id}/units$`), 'listDirectTranslationUnits', ['docId', 'translationTaskId']],
  ['POST', new RegExp(`^/api/documents/${id}/translate$`), 'translate', ['docId']],
  ['POST', new RegExp(`^/api/documents/${id}/export$`), 'exportDocument', ['docId']],
  ['GET', new RegExp(`^/api/documents/${id}/artifacts$`), 'listArtifacts', ['docId']],
  ['GET', new RegExp(`^/api/documents/${id}/artifact-cleanup$`), 'listArtifactCleanup', ['docId']],
  ['DELETE', new RegExp(`^/api/documents/${id}/artifacts/${id}$`), 'deleteArtifact', ['docId', 'artifactId']],
  ['GET', new RegExp(`^/api/documents/${id}/snapshots$`), 'listSnapshots', ['docId']],
  ['GET', new RegExp(`^/api/documents/${id}/snapshots/${id}$`), 'getSnapshot', ['docId', 'snapshotId']],
  ['DELETE', new RegExp(`^/api/documents/${id}/snapshots/${id}$`), 'deleteSnapshot', ['docId', 'snapshotId']],
  ['GET', new RegExp(`^/api/units/${id}$`), 'getUnit', ['unitId']],
  ['GET', new RegExp(`^/api/units/${id}/revisions$`), 'listRevisions', ['unitId']],
  ['PATCH', new RegExp(`^/api/units/${id}$`), 'writeRevision', ['unitId']],
  ['POST', new RegExp(`^/api/units/${id}/unaccept$`), 'unaccept', ['unitId']],
  ['POST', new RegExp(`^/api/revisions/${id}/accept$`), 'acceptRevision', ['revisionId']],
  ['GET', /^\/api\/tasks$/, 'listTasks'],
  ['GET', new RegExp(`^/api/tasks/${id}$`), 'getTask', ['taskId']],
  ['POST', new RegExp(`^/api/tasks/${id}/pause$`), 'pauseTask', ['taskId']],
  ['POST', new RegExp(`^/api/tasks/${id}/resume$`), 'resumeTask', ['taskId']],
  ['POST', new RegExp(`^/api/tasks/${id}/cancel$`), 'cancelTask', ['taskId']],
  ['POST', new RegExp(`^/api/tasks/${id}/abandon$`), 'abandonTask', ['taskId']],
  ['GET', /^\/api\/settings\/runtime$/, 'getRuntimeSettings'],
  ['PATCH', /^\/api\/settings\/runtime$/, 'updateRuntimeSettings'],
  ['GET', /^\/api\/settings\/first-run$/, 'getFirstRun'],
  ['PATCH', /^\/api\/settings\/first-run$/, 'updateFirstRun'],
  ['GET', /^\/api\/settings\/translation-entry$/, 'getTranslationEntry'],
  ['PATCH', /^\/api\/settings\/translation-entry$/, 'updateTranslationEntry'],
  ['GET', /^\/api\/settings\/locale$/, 'getInterfaceLocale'],
  ['PATCH', /^\/api\/settings\/locale$/, 'updateInterfaceLocale'],
  ['GET', /^\/api\/settings\/modelconfig$/, 'getSettings'],
  ['PATCH', /^\/api\/settings\/modelconfig$/, 'updateSettings'],
  ['POST', /^\/api\/settings\/modelconfig\/preset$/, 'selectModelPreset'],
  ['POST', /^\/api\/settings\/modelconfig\/impact$/, 'getModelReferenceImpact'],
  ['PATCH', /^\/api\/settings\/modelconfig\/connection$/, 'updateModelConnection'],
  ['POST', /^\/api\/settings\/modelconfig\/remove$/, 'removeModelReference'],
  ['POST', /^\/api\/settings\/modelconfig\/clear-selection$/, 'clearTranslationModel'],
  ['PUT', /^\/api\/settings\/credentials$/, 'setCredential'],
  ['POST', /^\/api\/ordinary\/candidate$/, 'ordinaryCandidate'],
  ['GET', /^\/api\/ordinary\/preview$/, 'getOrdinaryPreview'],
  ['POST', /^\/api\/ordinary\/preview$/, 'ordinaryPreview'],
  ['GET', /^\/api\/capabilities$/, 'capabilities'],
]

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' }

function loopback(host) { return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host.toLowerCase()) }
function hostname(header) {
  if (!header) return ''
  try { return new URL(`http://${header}`).hostname.toLowerCase() } catch { return '' }
}
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(serialize(body))
}
function importHeader(req) {
  try { return JSON.parse(decodeURIComponent(req.headers['x-ivoraige-import'])) } catch {}
}

// Both the named route and generic operation use this owner-only boundary.
// Only the in-process invocation can supply the temporary path and its disposer.
async function changePlugin(operations, req, url, signal) {
  if (url.search) throw new KernelError('INVALID_ARGUMENT', 'Plugin changes do not accept query parameters')
  if (req.headers['content-type'] !== 'application/octet-stream') {
    const body = await readBody(req)
    if (Object.hasOwn(body, 'path')) throw new KernelError('INVALID_ARGUMENT', 'Upload a plugin TAR instead of a server path')
    return operations.invoke('pluginChange', body, { signal })
  }
  const metadata = importHeader(req)
  if (metadata?.action !== 'install' || typeof metadata.id !== 'string' || !metadata.id.trim() ||
      Object.keys(metadata).some(key => !['id', 'action', 'confirm'].includes(key)) ||
      metadata.confirm !== undefined && metadata.confirm !== true)
    throw new KernelError('INVALID_ARGUMENT', 'Expected plugin id, install action and optional download confirmation')
  const length = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(length) || length < 1 || length > 2 ** 31)
    throw new KernelError('INVALID_ARGUMENT', 'Plugin TAR requires a length from 1 byte to 2 GiB')
  const directory = await mkdtemp(join(tmpdir(), 'ivoraige-upload-'))
  const path = join(directory, 'plugin.tar')
  const dispose = () => rm(directory, { recursive: true, force: true, maxRetries: 3 })
  try {
    const file = createWriteStream(path, { flags: 'wx', mode: 0o600 })
    await pipeline(req, file, { signal })
    if (file.bytesWritten !== length) throw new KernelError('INVALID_ARGUMENT', 'Incomplete plugin TAR')
    return await operations.invoke('pluginChange', { ...metadata, path }, { signal, dispose })
  } catch (error) {
    await dispose()
    if (error.code === 'ENOSPC') throw new KernelError('UPSTREAM_FAILURE', 'Free up disk space and retry the upload')
    if (signal.aborted) throw new KernelError('UPSTREAM_FAILURE', 'Plugin upload canceled', { canceled: true })
    throw error
  }
}

// Keep large document bytes out of browser JSON.
async function readBinaryImport(req, url) {
  const limit = resourcePolicy.binaryImportBytes
  const length = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(length) || length < 1 || length > limit)
    throw new KernelError('INVALID_ARGUMENT', 'Binary import requires a file length from 1 byte to 64 MiB')
  const metadata = importHeader(req)
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || url.search ||
      ['path', 'content', 'contentBase64'].some(key => Object.hasOwn(metadata, key)))
    throw new KernelError('INVALID_ARGUMENT', 'Binary import requires file metadata without a second source')
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > length) throw new KernelError('INVALID_ARGUMENT', 'Binary import exceeds the declared length')
    chunks.push(chunk)
  }
  if (bytes !== length) throw new KernelError('INVALID_ARGUMENT', 'Incomplete binary import')
  return { ...metadata, contentBase64: Buffer.concat(chunks, bytes).toString('base64') }
}

async function readBody(req) {
  const limit = resourcePolicy.requestJsonBytes
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new KernelError('INVALID_ARGUMENT', 'Request body exceeds 10 MiB')
    chunks.push(chunk)
  }
  if (!size) return {}
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
    throw new KernelError('INVALID_ARGUMENT', 'Request body must be JSON')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new KernelError('INVALID_ARGUMENT', 'Request body must be a JSON object')
  return value
}
function queryParams(searchParams) {
  const query = Object.fromEntries(searchParams)
  if (query.limit !== undefined) {
    const limit = Number(query.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw new KernelError('INVALID_ARGUMENT', 'limit must be an integer from 1 to 500')
    query.limit = limit
  }
  return query
}

function decodePath(value) {
  try { return decodeURIComponent(value) }
  catch { throw new KernelError('INVALID_ARGUMENT', 'Invalid URL encoding') }
}
async function staticFile(res, staticDir, pathname, headOnly) {
  if (!staticDir) throw new KernelError('NOT_FOUND', 'Route not found')
  const decoded = decodePath(pathname)
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..'))
    throw new KernelError('NOT_FOUND', 'Route not found')
  const root = await realpath(staticDir).catch(() => { throw new KernelError('NOT_FOUND', 'Route not found') })
  const file = resolve(root, `.${decoded === '/' ? '/index.html' : decoded}`)
  const rel = relative(root, file)
  if (rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep))
    throw new KernelError('NOT_FOUND', 'Route not found')
  let resolved, info
  try { resolved = await realpath(file); info = await stat(resolved) } catch { throw new KernelError('NOT_FOUND', 'Route not found') }
  const realRel = relative(root, resolved)
  if (!info.isFile() || realRel.startsWith(`..${sep}`) || realRel === '..' || realRel.startsWith(sep))
    throw new KernelError('NOT_FOUND', 'Route not found')
  res.writeHead(200, { 'Content-Length': info.size, 'Content-Type': mime[extname(resolved)] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff' })
  if (headOnly) return res.end()
  createReadStream(resolved).once('error', () => res.destroy()).pipe(res)
}

function events(req, res, app, taskId, activeEvents) {
  const unsubscribe = app.operations.subscribe(event => {
    if (taskId && event?.data?.taskId !== taskId) return
    if (!/^[\w.]+$/.test(event?.type ?? '')) return
    res.write(`event: ${event.type}\ndata: ${serialize(event.data)}\n\n`)
  })
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Event-Id': String(Date.now()) })
  res.write(': connected\n\n')
  activeEvents.add(res)
  const cleanup = () => { unsubscribe?.(); activeEvents.delete(res) }
  req.once('close', cleanup)
  res.once('close', cleanup)
}

function stateEvents(req, res, app, scope, activeEvents) {
  if (!app.events) throw new KernelError('COMPONENT_MISSING', 'State event entry is not enabled')
  const session = app.events.subscribe(scope, { owner: true })
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
  let blocked = false, closed = false, delivered = -1
  const sendEvent = (type, data) => {
    try { blocked = !res.write(`event: ${type}\ndata: ${serialize(data)}\n\n`) }
    catch { res.destroy() }
  }
  const sendNotice = notice => {
    if (closed || blocked || delivered === Infinity ||
        (notice.type !== 'resync-required' && notice.stateRevision <= delivered)) return
    delivered = notice.type === 'resync-required' ? Infinity : notice.stateRevision
    sendEvent(notice.type, notice)
  }
  const onDrain = () => {
    blocked = false
    // The session already owns a bounded buffer and overflow/resync policy.
    // A false write accepted that frame; resume only notices after its revision.
    for (const notice of session.drain()) {
      if (closed || blocked) break
      sendNotice(notice)
    }
  }
  const unsubscribe = session.onNotice(sendNotice)
  res.on('drain', onDrain)
  activeEvents.add(res)
  const cleanup = () => {
    closed = true
    res.off('drain', onDrain)
    unsubscribe(); session.close(); activeEvents.delete(res)
  }
  req.once('close', cleanup)
  res.once('close', cleanup)
  sendEvent('state.ready', session.ready)
}

async function listenHttp(app, { host = '127.0.0.1', port = 8787, staticDir, allowedHosts = [],
  mcp = false, authorizeOwner, updates } = {}) {
  if (!loopback(host)) throw new KernelError('INVALID_ARGUMENT',
    'Non-loopback listening requires DSH token authentication, which is not configured')
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new KernelError('INVALID_ARGUMENT', 'port must be an integer from 0 to 65535')
  if (app.host?.lifetime === 'ephemeral') throw new KernelError('CONFLICT',
    'Temporary owners cannot expose HTTP', { reason: 'temporary-owner' })
  if (!app.host && typeof authorizeOwner !== 'function') throw new KernelError('UNAUTHORIZED',
    'HTTP requires an explicit owner authorization callback', { reason: 'owner-authentication-required' })
  let mcpEndpoint = mcp && app.mcp ? (await import('./mcp.mjs')).createMcpHttp(app) : undefined
  let mcpChanging = false
  const entryStatus = () => ({ mcp: {
    available: Boolean(app.mcp), enabled: Boolean(mcpEndpoint), busy: mcpChanging,
    address: mcpEndpoint ? actualOrigin + '/mcp' : null,
  } })
  async function setMcpEnabled(enabled, signal) {
    function assertChangeAllowed() {
      if (closing) throw new KernelError('PRECONDITION_FAILED', 'HTTP entry is closing', { reason: 'entry-not-ready' })
      if (signal?.aborted) throw new KernelError('CONFLICT', 'Entry request was cancelled', { reason: 'request-cancelled' })
      app.host?.control.assertAcceptingBusiness()
    }
    assertChangeAllowed()
    if (!app.mcp) throw new KernelError('COMPONENT_MISSING', 'This owner has no MCP plugin', { reason: 'entry-unavailable' })
    if (mcpChanging) throw new KernelError('CONFLICT', 'MCP is already changing state', { reason: 'entry-busy' })
    if (enabled === Boolean(mcpEndpoint)) return
    // Both authenticated entry points share the same admission and mutation.
    // Once endpoint cleanup starts it must finish even if its caller leaves.
    const release = app.host?.control.beginAdmission()
    mcpChanging = true
    try {
      app.host?.signalEntryChange?.()
      if (enabled) {
        const { createMcpHttp } = await import('./mcp.mjs')
        assertChangeAllowed()
        mcpEndpoint = createMcpHttp(app)
      } else {
        // Refuse new MCP requests while the old transport closes; WebUI stays online.
        const previous = mcpEndpoint
        mcpEndpoint = undefined
        await previous.close()
      }
    } finally {
      mcpChanging = false
      release?.()
      app.host?.signalEntryChange?.()
    }
  }
  const activeEvents = new Set()
  const controllers = new Set()
  let closing = false, stopUpdates
  const server = createServer((req, res) => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    controllers.add(controller)
    req.once('aborted', abort)
    res.once('close', abort)
    const pending = handle(req, res, controller.signal).finally(() => {
      controllers.delete(controller)
      req.off('aborted', abort); res.off('close', abort)
    })
    pending.catch(() => res.destroy())
  })
  async function handle(req, res, signal) {
    try {
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      if (closing) throw new KernelError('COMPONENT_MISSING', 'HTTP entry is closing')
      const incomingHost = hostname(req.headers.host)
      if (!loopback(incomingHost) && !allowedHosts.includes(incomingHost))
        throw new KernelError('FORBIDDEN_HOST', 'Host is not allowed')
      if (req.headers.origin) {
        let origin
        try { origin = new URL(req.headers.origin) } catch { throw new KernelError('FORBIDDEN_HOST', 'Origin is not allowed') }
        if (origin.host.toLowerCase() !== String(req.headers.host).toLowerCase() ||
            !['http:', 'https:'].includes(origin.protocol))
          throw new KernelError('FORBIDDEN_HOST', 'Origin is not allowed')
      }
      const url = new URL(req.url, `http://${req.headers.host}`)
      const pathname = url.pathname
      if (pathname.startsWith('/api/') || pathname === '/mcp' || pathname.startsWith('/mcp/')) {
        if (app.host) {
          const ownerSession = app.host.session
          if (!ownerSession) throw new KernelError('UNAUTHORIZED', 'Owner pairing is not ready',
            { reason: 'owner-authentication-required' })
          if (pathname === '/api/host/session' && req.method === 'POST') {
            const body = await readBody(req)
            if (Object.keys(body).length !== 1 || typeof body.credential !== 'string')
              throw new KernelError('INVALID_ARGUMENT', 'Invalid owner session exchange', { reason: 'invalid-request' })
            const exchanged = ownerSession.exchange({ credential: body.credential,
              requestOrigin: req.headers.origin, host: req.headers.host })
            send(res, 200, { apiVersion: '2.0', dataDomainRef: exchanged.dataDomainRef,
              generation: exchanged.generation, csrfToken: exchanged.csrfToken }, { 'Set-Cookie': exchanged.setCookie })
            return
          }
          // A replacement owner can reuse the same loopback port and cookie name.
          // Reject stale pages before reading data, rotating CSRF or dispatching a write.
          const expected = req.headers['x-ivoraige-generation']
          if (expected !== undefined && expected !== app.host.generation)
            throw new KernelError('UNAUTHORIZED', 'Local authorization required', { reason: 'owner-authentication-required' })
          if (pathname === '/api/host/session/refresh' && req.method === 'POST') {
            send(res, 200, { apiVersion: '2.0', ...ownerSession.refreshCsrf({ cookie: req.headers.cookie,
              requestOrigin: req.headers.origin, host: req.headers.host, method: req.method }) })
            return
          }
          try {
            ownerSession.authenticate({ cookie: req.headers.cookie, requestOrigin: req.headers.origin,
              host: req.headers.host, csrfToken: req.headers['x-ivoraige-csrf'], method: req.method })
          } catch (error) {
            // Only this pre-dispatch boundary may authorize a safe write retry.
            // A business error with the same status/reason must not replay work.
            if (error.code === 'FORBIDDEN_HOST' && error.details?.reason === 'owner-csrf-stale')
              res.setHeader('X-Ivoraige-CSRF-Refresh', 'required')
            throw error
          }
        } else if (await authorizeOwner(req) !== true) throw new KernelError('UNAUTHORIZED',
          'Owner authorization required', { reason: 'owner-authentication-required' })
      }
      if (app.host && pathname === '/api/host-control' && req.method === 'POST') {
        const request = validateHostRequest(await readBody(req))
        if (!['state', 'drain', 'exit', 'operation'].includes(request.action) ||
          Object.hasOwn(request, 'capability') || Object.hasOwn(request, 'expectedProcess')) {
          throw new KernelError('INVALID_ARGUMENT', 'Invalid host control action',
            { reason: 'invalid-request' })
        }
        if (request.expectedGeneration !== app.host.generation) throw new KernelError('CONFLICT',
          'Host generation changed', { reason: 'stale-generation' })
        const result = await app.host.handleControl(request.action, { ...request.params,
          expectedGeneration: request.expectedGeneration })
        const key = request.action === 'state' ? 'state' : request.action === 'operation' ? 'operation' : null
        send(res, 200, { apiVersion: '2.0', interfaceVersion: 'HostControl@1', minor: 0,
          requestId: request.requestId, ...(key ? { [key]: result } : result) })
        return
      }
      if (app.host && pathname === '/api/desktop-preferences' && ['GET', 'POST'].includes(req.method)) {
        const command = req.method === 'POST' ? preferenceCommand(await readBody(req)) : undefined
        const preferences = await app.host.desktopPreferences?.(command)
        if (command && !preferences) throw new KernelError('COMPONENT_MISSING', 'No active tray')
        send(res, 200, { preferences: preferences ?? null })
        return
      }
      if (app.host && pathname === '/api/desktop-updates') {
        if (req.method === 'GET') {
          stopUpdates ??= updates?.watch?.(() => activeEvents.size > 0)
          send(res, 200, updates ? await updates.run('status') : { available: false })
          return
        }
        if (req.method === 'POST' && updates) {
          const body = await readBody(req)
          if (!body || Object.keys(body).length !== 1 || !updates.commands.includes(body.action))
            throw new KernelError('INVALID_ARGUMENT', 'Invalid update command')
          send(res, 200, await updates.run(body.action, { signal }))
          return
        }
        throw new KernelError('COMPONENT_MISSING', 'Managed updates unavailable')
      }
      if (req.method === 'GET' && pathname === '/api/entries') {
        send(res, 200, entryStatus()); return
      }
      if (req.method === 'GET' && pathname === '/api/entries/mcp/configuration') {
        if (!app.host?.mcpConfiguration || !app.mcp)
          throw new KernelError('COMPONENT_MISSING', 'MCP configuration requires a resident host with MCP enabled.')
        send(res, 200, { configuration: await app.host.mcpConfiguration() })
        return
      }
      if (req.method === 'POST' && pathname === '/api/entries/mcp') {
        const body = await readBody(req)
        if (Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean')
          throw new KernelError('INVALID_ARGUMENT', 'MCP entry requires a Boolean enabled value')
        await setMcpEnabled(body.enabled, signal)
        send(res, 200, entryStatus()); return
      }
      if (pathname === '/mcp') {
        if (!mcpEndpoint) throw new KernelError('NOT_FOUND', 'The HTTP MCP endpoint is disabled')
        await mcpEndpoint.handle(req, res); return
      }
      if (req.method === 'GET' && pathname === '/api/events/state') {
        stateEvents(req, res, app, Object.fromEntries(url.searchParams), activeEvents); return
      }
      if (req.method === 'GET' && pathname === '/api/state') {
        if (!app.events) throw new KernelError('COMPONENT_MISSING', 'State event entry is not enabled')
        const session = app.events.getSession(url.searchParams.get('subscriptionId'))
        const snapshot = session.snapshot()
        session.acknowledge(snapshot.stateRevision)
        send(res, 200, { apiVersion: '2.0', ...snapshot }); return
      }
      if (req.method === 'GET' && pathname === '/api/operations') {
        if (!app.operationCatalog) throw new KernelError('COMPONENT_MISSING', 'Operation discovery is not enabled')
        send(res, 200, { apiVersion: '2.0', operations: app.operationCatalog.list().map(({ id, requires, longRunning, cancellable }) =>
          ({ id, requires, longRunning, cancellable, available: app.operationCatalog.available({ id, requires }) })) }); return
      }
      const dynamicOperation = /^\/api\/operations\/([^/]+)$/.exec(pathname)
      if (req.method === 'POST' && (dynamicOperation || pathname === '/api/plugins/change')) {
        const operation = dynamicOperation ? decodePath(dynamicOperation[1]) : 'pluginChange'
        if (operation === 'componentLocal') throw new KernelError('INVALID_ARGUMENT', 'Local manifests require the CLI')
        const result = operation === 'pluginChange' ? await changePlugin(app.operations, req, url, signal)
          : await app.operations.invoke(operation, await readBody(req), { signal })
        send(res, 200, result)
        return
      }
      if (req.method === 'GET' && (pathname === '/api/events' || /^\/api\/tasks\/[^/]+\/events$/.test(pathname))) {
        events(req, res, app, pathname === '/api/events' ? undefined : decodePath(pathname.split('/')[3]), activeEvents); return
      }
      const download = req.method === 'GET' && /^\/api\/artifacts\/[^/]+\/download$/.exec(pathname)
      if (download) {
        const artifactId = decodePath(pathname.split('/')[3])
        if (app.resources) {
          let resource, stream, disconnected = false
          const finish = () => { if (resource) void resource.close().catch(error => res.destroy(error)) }
          const disconnect = () => { disconnected = true; stream?.destroy(); finish() }
          res.once('close', disconnect)
          try {
            resource = await app.resources.openArtifact(artifactId, { signal })
            if (disconnected || res.destroyed || signal.aborted) { await resource.close(); return }
            stream = resource.file.createReadStream({ autoClose: false })
            stream.once('end', finish)
            stream.once('error', error => { finish(); res.destroy(error) })
            res.writeHead(200, { 'Content-Type': resource.contentType,
              'Content-Length': resource.size, 'Content-Disposition': `attachment; filename="${String(resource.filename).replace(/["\r\n]/g, '_')}"`,
              'X-Content-Type-Options': 'nosniff' })
            stream.pipe(res)
          } catch (error) { await resource?.close(); throw error }
          return
        }
        let artifact, stream, closed = false, released = false
        const release = () => {
          if (!artifact || released) return
          released = true
          artifact.release?.()
        }
        res.once('close', () => { closed = true; stream?.destroy(); release() })
        try {
          artifact = await app.operations.artifact(artifactId, { retain: true })
          if (closed || res.destroyed) { release(); return }
          if (!artifact?.path) throw new KernelError('NOT_FOUND', 'Artifact not found')
          let info
          try { info = await stat(artifact.path) } catch (error) {
            if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new KernelError('NOT_FOUND', 'Artifact not found')
            throw error
          }
          if (closed || res.destroyed) { release(); return }
          if (!info.isFile()) throw new KernelError('NOT_FOUND', 'Artifact not found')
          stream = createReadStream(artifact.path)
          let streamError
          stream.once('close', release)
          stream.on('error', error => { streamError = error; if (!closed && res.headersSent) res.destroy(error) })
          const opened = await new Promise((resolveOpen, rejectOpen) => {
            const onOpen = () => { stream.off('error', onError); stream.off('close', onClose); resolveOpen(true) }
            const onError = error => { stream.off('open', onOpen); stream.off('close', onClose); rejectOpen(error) }
            const onClose = () => { stream.off('open', onOpen); stream.off('error', onError); resolveOpen(false) }
            stream.once('open', onOpen)
            stream.once('error', onError)
            stream.once('close', onClose)
          }).catch(error => {
            if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new KernelError('NOT_FOUND', 'Artifact not found')
            throw error
          })
          if (closed || res.destroyed || !opened) { stream.destroy(); release(); return }
          if (streamError) throw streamError
          res.writeHead(200, { 'Content-Type': artifact.contentType ?? 'application/octet-stream',
            'Content-Length': info.size, 'Content-Disposition': `attachment; filename="${String(artifact.filename ?? artifactId).replace(/["\r\n]/g, '_')}"`,
            'X-Content-Type-Options': 'nosniff' })
          stream.pipe(res)
        } catch (error) { stream?.destroy(); release(); throw error }
        return
      }
      for (const [method, pattern, operation, keys = []] of routes) {
        const match = method === req.method && pattern.exec(pathname)
        if (!match) continue
        const ids = Object.fromEntries(keys.map((key, index) => [key, decodePath(match[index + 1])]))
        const binary = operation === 'importDocument' && req.headers['content-type'] === 'application/octet-stream'
        const body = binary ? await readBinaryImport(req, url) :
          ['POST', 'PATCH', 'PUT'].includes(method) ? await readBody(req) : {}
        const result = await app.operations.invoke(operation, { ...queryParams(url.searchParams), ...body, ...ids }, { signal })
        send(res, 200, result)
        return
      }
      if (pathname.startsWith('/api/')) throw new KernelError('NOT_FOUND', 'Route not found')
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new KernelError('NOT_FOUND', 'Route not found')
      await staticFile(res, staticDir, pathname, req.method === 'HEAD')
    } catch (error) {
      if (res.headersSent) { res.destroy(); return }
      const result = errorEnvelope(error)
      send(res, result.status, result.body)
    }
  }
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(port, host, resolveListen)
    })
  } catch (error) {
    try { await mcpEndpoint?.close() } catch (cleanupError) { console.error('MCP cleanup failed:', cleanupError) }
    throw error
  }
  const address = server.address()
  const actualOrigin = `http://${host.includes(':') ? `[${host}]` : host}:${address.port}`
  try {
    if (app.host) app.host.bindHttp(actualOrigin, {
      entryStatus: () => closing ? null : entryStatus(), setMcpEnabled,
      hasActivity: closed => closing || controllers.size > 0 || (closed && activeEvents.size > 0),
    })
  } catch (error) {
    await new Promise(resolveClose => server.close(() => resolveClose()))
    await mcpEndpoint?.close()
    throw error
  }
  let closePromise
  const entry = { url: actualOrigin,
    close: () => {
      if (closePromise) return closePromise
      closing = true
      stopUpdates?.()
      app.host?.signalTray?.()
      closePromise = (async () => {
      let failure
      const stopped = new Promise((resolveClose, rejectClose) => server.close(error => error ? rejectClose(error) : resolveClose()))
      for (const controller of controllers) controller.abort()
      try { await mcpEndpoint?.close() } catch (error) { failure = error }
      for (const response of activeEvents) {
        try { response.end() } catch (error) { failure ??= error }
      }
      server.closeAllConnections()
      try { await stopped }
      catch (error) { failure ??= error }
      // The operation catalog drains request handlers before storage withdrawal.
      if (failure) throw failure
      })()
      return closePromise
    } }
  return entry
}

export class HttpEntry extends Service {
  static inject = ['ivoraige.operations', 'ivoraige.capabilities']
  constructor(ctx) {
    super(ctx, 'ivoraige.httpEntry')
    this.handles = new Set()
    this.closing = false
    ctx.effect(() => () => this.close())
  }
  async listen(app, options) {
    if (this.closing) throw new KernelError('COMPONENT_MISSING', 'HTTP entry is closed')
    const handle = await listenHttp(app, options)
    if (this.closing) { await handle.close(); throw new KernelError('COMPONENT_MISSING', 'HTTP entry is closed') }
    this.handles.add(handle)
    return { url: handle.url, close: async () => { await handle.close(); this.handles.delete(handle) } }
  }
  async close() {
    this.closing = true
    await Promise.all([...this.handles].map(async handle => { await handle.close(); this.handles.delete(handle) }))
  }
}

export async function serve(app, options) {
  if (!app.ctx) return listenHttp(app, options) // Compatibility for a caller-owned facade.
  const entry = app.ctx.get('ivoraige.httpEntry')
  if (!entry) throw new KernelError('COMPONENT_MISSING', 'HTTP entry is not enabled')
  return entry.listen(app, options)
}
