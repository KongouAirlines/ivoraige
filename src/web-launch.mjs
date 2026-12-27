import { mkdir, realpath, unlink, rmdir, readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defaultDataDirectory } from './data-directory.mjs'
import { KernelError } from './errors.mjs'
import { installedWindowsApp, windowsEntry } from './windows-installation.mjs'
import { webDirectory } from './web-assets.mjs'
import { isSea } from 'node:sea'
import { residentHttp } from './host-client.mjs'
import { assertPrivateDirectory, createPrivateFile, ensurePrivateDirectory } from './host-permissions.mjs'

const pairingLifetimeMs = 30_000

async function removePairingDirectory(directory) {
  try { await assertPrivateDirectory(directory) }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  try { await unlink(join(directory, 'open.html')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  try { await rmdir(directory) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

export async function createBrowserPairingPage(dataDir, url, credential, settingsOnly = false) {
  const root = join(dataDir, '.browser-pairing')
  await ensurePrivateDirectory(root)
  // Reap only our expired, uniquely named pages. A crash cannot run a timer.
  for (const name of await readdir(root)) {
    const match = /^(\d{13})-([0-9a-f-]{36})$/.exec(name)
    if (!match || Date.now() - Number(match[1]) < pairingLifetimeMs) continue
    await removePairingDirectory(join(root, name)).catch(() => {})
  }
  const directory = join(root, `${Date.now()}-${randomUUID()}`)
  await ensurePrivateDirectory(directory)
  const path = join(directory, 'open.html')
  const target = `${url}/${settingsOnly ? '?view=settings' : ''}#owner=${encodeURIComponent(credential)}`
  // The opener sees only a file URL. The credential stays in a private file
  // until the browser loads it and moves to the loopback page.
  const html = `<!doctype html><html><head><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'"></head><body><script>location.replace(${JSON.stringify(target)})</script></body></html>`
  let timer
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    clearTimeout(timer)
    await removePairingDirectory(directory)
    cleaned = true
  }
  try {
    await createPrivateFile(path, html)
    timer = setTimeout(() => { void cleanup().catch(() => {}) }, pairingLifetimeMs)
    timer.unref()
    return { url: pathToFileURL(path).href, cleanup }
  } catch (error) {
    await cleanup().catch(() => {})
    throw error
  }
}

export async function openBrowser(url) {
  const { spawn } = await import('node:child_process')
  // Only a private local file URL reaches the platform opener.
  const [command, args] = process.platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    // Report a missing handler even when the system opener itself starts.
    // Some Linux openers run for the whole browser lifetime.
    const finish = success => {
      clearTimeout(timer)
      child.unref()
      if (success) resolve()
      else reject(new Error('Could not open the browser. Run ivoraige web again.'))
    }
    const timer = setTimeout(() => finish(true), 1500)
    child.once('error', () => finish(false))
    child.once('exit', code => finish(code === 0))
  })
}

export async function waitForWeb(running) {
  if (running.reused) return 0
  let onSignal
  try { await Promise.race([running.whenClosed, new Promise(done => {
    onSignal = done; process.once('SIGINT', done); process.once('SIGTERM', done)
  })]) }
  finally {
    if (onSignal) { process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal) }
    await running.close()
  }
  return 0
}

export async function launch({ dataDir = defaultDataDirectory(), store, open = true, port = 0,
  appRoot = process.env.IVORAIGE_APP_ROOT ?? (isSea() ? dirname(process.execPath) : resolve(import.meta.dirname, '..')),
  components = {}, settingsOnly = false, shell = false, opener = openBrowser, pairWindow, stderr = process.stderr, registryRoot,
  pdfTools = process.env.IVORAIGE_PDF_TOOLS_PYTHON ? {
    command: process.env.IVORAIGE_PDF_TOOLS_PYTHON,
    ...(process.env.IVORAIGE_PDF_TOOLS_RUNNER ? { args: [process.env.IVORAIGE_PDF_TOOLS_RUNNER] } : {}),
  } : undefined } = {}) {
  const installed = await installedWindowsApp(appRoot)
  if (open || shell) windowsEntry(installed, typeof pairWindow === 'function' ? 'desktop' : 'web')
  if (shell && open && !pairWindow && !await webDirectory(appRoot))
    throw new KernelError('COMPONENT_MISSING',
      'Web workbench unavailable. Install the Web component or the full npm package, then run ivoraige web again.')
  await mkdir(dataDir, { recursive: true })
  dataDir = await realpath(dataDir)
  const { startHost } = await import('./app.mjs')
  const app = await startHost({ store: store ?? join(dataDir, 'store.sqlite'), settingsDir: join(dataDir, 'settings'),
    components: { directory: join(dataDir, 'components'), ...components }, registryRoot, pdfTools },
    { useResidentConfig: (shell || typeof pairWindow === 'function') && !Object.keys(components).length })
  let pairing, openFailed = false
  try {
    let url
    if (app.reused) {
      const info = await residentHttp(app.client)
      if (!info.url) throw new KernelError('CONFLICT', 'The owner has no browser entry', { reason: 'owner-http-unavailable' })
      url = info.url
    } else {
      const { serve } = await import('./http.mjs')
      let updates
      if (installed) {
        try {
          const { openWindowsUpdates } = await import('./shell-updates.mjs')
          updates = await openWindowsUpdates({ installation: installed, dataDir })
        } catch { stderr.write('Installed updates unavailable. Check the installation channel.\n') }
      } else if (process.env.IVORAIGE_CHANNEL_ROOT) {
        try {
          const { openUpdates } = await import('./shell-updates.mjs')
          updates = await openUpdates({ base: process.env.IVORAIGE_CHANNEL_ROOT, dataDir,
            variant: process.env.IVORAIGE_CHANNEL_VARIANT })
        } catch { stderr.write('Managed updates unavailable. Check the installation channel.\n') }
      }
      // Desktop pairing also consumes these pages. Only a browser launch needs the Web entry.
      const staticDir = !installed || installed.entries.web || installed.entries.desktop ? join(appRoot, 'dist', 'web') : undefined
      const server = await serve(app, { port, staticDir, mcp: false, updates })
      url = server.url
    }
    if (open) {
      // A host can be healthy without the optional workbench. Check its
      // actual resources before issuing a credential or pairing a desktop or browser view.
      const { fetch } = await import('undici')
      const probe = { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(5000) }
      const files = [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css']]
      const ready = await Promise.all(files.map(async ([path, mime]) => {
        const response = await fetch(new URL(path, url), probe).catch(() => null)
        return response?.ok && response.headers.get('content-type')?.startsWith(mime) &&
          response.headers.get('content-length') !== '0'
      }))
      if (!ready.every(Boolean))
        throw new KernelError('COMPONENT_MISSING',
          'Web workbench unavailable. Install the Web component or the full npm package, then run ivoraige web again.')
      const bootstrap = app.reused ? await app.client.request('ownerBootstrap') : app.host.browserBootstrap()
      if (pairWindow) {
        await pairWindow({ url, credential: bootstrap.credential }, app.generation)
      } else {
        pairing = await createBrowserPairingPage(dataDir, url, bootstrap.credential, settingsOnly)
        try { await opener(pairing.url) }
        catch {
          await pairing.cleanup()
          pairing = undefined
          openFailed = true
          stderr.write('Could not open the browser. The owner remains available to CLI and MCP. Run ivoraige web again with the same data directory.\n')
        }
      }
    }
    return { app: app.reused ? undefined : app, url, reused: app.reused, dataDir,
      generation: app.generation, dataDomainRef: app.dataDomainRef, openFailed,
      whenClosed: app.host?.whenClosed, close: async () => {
        await pairing?.cleanup()
        await app.dispose()
      } }
  } catch (error) {
    await pairing?.cleanup().catch(() => {})
    try { await app.dispose() } catch { /* Incomplete disposal retains ownership. */ }
    throw error
  }
}

// Private child of the installed GUI and tray. Only a bounded status token
// goes through stdout. Browser pairing still uses a private, expiring file.
if (import.meta.main && process.env.IVORAIGE_INSTALL_STATE) {
  const [action, dataDir, ...extra] = process.argv.slice(2)
  let running
  try {
    if (!['--web', '--web-settings'].includes(action) || !dataDir || extra.length) throw new Error('Invalid browser request')
    running = await launch({ dataDir, shell: true, settingsOnly: action === '--web-settings' })
    if (running.openFailed) {
      await running.close()
      process.stdout.end('browser-failed\n')
      process.exitCode = 4
    } else {
      process.stdout.end('opening-web\n')
      await waitForWeb(running)
    }
  } catch (error) {
    if (!process.stdout.writableEnded) process.stdout.end(error.details?.reason === 'owner-permissions-unverified'
      ? 'host-permissions\n' : error.code === 'COMPONENT_MISSING' ? 'repair-web\n' : 'browser-failed\n')
    process.exitCode = 1
  }
}
