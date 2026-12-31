import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { compareBuild } from 'semver'
import packageInfo from '../package.json' with { type: 'json' }
import { PluginReceipt, pluginFailureCode } from './plugin-receipt.mjs'
import { Service } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'
import { waitForDeadline } from './host-deadline.mjs'
import { waitForJob } from './job-wait.mjs'
import { COMPONENT_SETTINGS_NS } from './component-settings.mjs'
import { findComponent, inspectComponent, loadManifest, repositoryPath } from './component-package.mjs'
import { loadComponentRelease, stageComponent } from './component-stage.mjs'

const terminal = new Set(['completed', 'failed', 'killed'])

async function publishDirectory(source, destination) {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(source, destination) } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || attempt >= 5) throw error
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
}

export class Components extends Service {
  static inject = ['jobs', 'settings', 'ivoraige.componentsSettings']

  constructor(ctx, config = {}) {
    super(ctx, 'ivoraige.components')
    if (typeof config.directory !== 'string' || !config.directory.trim()) {
      throw new KernelError('INVALID_ARGUMENT', 'Component installation directory is required')
    }
    this.directory = resolve(config.directory)
    this.settingsDir = config.settingsDir && resolve(config.settingsDir)
    this.storePath = config.storePath
    this.explicitSource = config.explicitSource
    if (this.settingsDir && config.storePath) this.receipt = new PluginReceipt(this.settingsDir, config.storePath)
    this.repository = repositoryPath(config.repository)
    this.releaseTag = config.releaseTag
    this.pluginRelease = packageInfo.ivoraige?.pluginRelease
    this.fetcher = config.fetcher ?? fetch
    this.jobs = ctx.jobs
    this.tasks = new Map()
    this.closing = false
    ctx.effect(() => this.jobs.events.subscribe({ owner: undefined }, event => {
      if (this.tasks.has(event.job?.id)) this.changed(event.job.id)
    }))
    this.detachController = this.jobs.attachController('ivoraige component installs')
    ctx.effect(() => () => this.detachController(), 'component install controller')
  }

  async startProfile() {
    if (this.receipt) this.pluginError = await this.receipt.read().catch(() => undefined)
  }

  async getInstalledPdf() {
    const selected = this.ctx.get('ivoraige.componentsSettings').selected()
    if (!selected) return null
    try {
      const root = resolve(selected)
      const rel = relative(this.directory, root)
      if (!rel || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) return null
      if (await realpath(root) !== root) return null
      const config = JSON.parse(await readFile(join(root, 'component.json'), 'utf8'))
      return await inspectComponent(root, { id: 'babeldoc', version: config.version,
        platform: process.platform, arch: process.arch, protocolVersion: 1 })
    } catch { return null }
  }

  async status() {
    const selected = this.ctx.get('ivoraige.componentsSettings').selected()
    const installed = await this.getInstalledPdf()
    const latestTaskId = [...this.tasks.keys()].at(-1)
    return { installed, unavailable: selected && !installed ? 'Selected PDF component is missing or invalid' : null,
      repository: this.repository, releaseTag: this.releaseTag ?? null,
      restartRequired: [...this.tasks.values()].some(row => row.restartRequired),
      task: latestTaskId ? this.getTask(latestTaskId) : null }
  }

  release(signal) { return loadComponentRelease(this, signal) }

  async catalog() {
    await mkdir(this.directory, { recursive: true })
    const { manifest } = await this.release()
    return { repository: this.repository, releaseTag: this.releaseTag,
      components: manifest.components.map(({ id, version, platform, arch, protocolVersion,
        package: pkg, assets }) => ({ id, version, platform, arch, protocolVersion,
          size: pkg.size + (assets?.size ?? 0), assetsIncluded: Boolean(assets) })) }
  }

  install({ id = 'babeldoc', version, platform = process.platform, arch = process.arch } = {}) {
    if (id !== 'babeldoc') throw new KernelError('INVALID_ARGUMENT', 'Only the official BabelDOC PDF component is supported')
    return this.start({ id, version, platform, arch, source: 'release' })
  }

  installLocal({ manifestPath, id = 'babeldoc', version, platform = process.platform,
    arch = process.arch } = {}) {
    if (typeof manifestPath !== 'string' || !manifestPath.trim()) {
      throw new KernelError('INVALID_ARGUMENT', 'Local installation requires manifestPath')
    }
    if (id !== 'babeldoc') throw new KernelError('INVALID_ARGUMENT', 'Only the official BabelDOC PDF component is supported')
    return this.start({ id, version, platform, arch, source: 'local', manifestPath: resolve(manifestPath) })
  }

  async changePlugin({ id, action, path, confirm }, { dispose } = {}) {
    if (!this.receipt) throw new KernelError('COMPONENT_MISSING', 'Plugin management requires a settings profile')
    if (path !== undefined && (action !== 'install' || typeof path !== 'string' || !path.trim()))
      throw new KernelError('INVALID_ARGUMENT', 'Only installation accepts a local package')
    const { pluginCatalog } = await import('./plugin-catalog.mjs')
    const parser = this.ctx.get('ivoraige.parse')
    const choices = await pluginCatalog(parser?.componentStatus() ?? {}, this, parser)
    const plugin = choices.find(item => item.id === id)
    if (this.pendingPlugin || this.pluginTaskId) throw this.busy()
    if (!plugin || (action === 'install' && !plugin.installMethods.includes(path ? 'local' : 'catalog')))
      throw new KernelError('COMPONENT_MISSING', 'No compatible plugin package is available for this source')
    if (!plugin.actions.includes(action))
      throw new KernelError('PRECONDITION_FAILED', 'The plugin cannot be changed in its current state')
    if (action === 'install' && plugin.download && !confirm) {
      const { bytes, sources, termsUrl, modelsUrl } = plugin.download
      throw new KernelError('PRECONDITION_FAILED',
        'This plugin downloads ' + (bytes / 1e9).toFixed(2) + ' GB from ' + sources.join(', ') +
        '. Review ' + termsUrl + ' and ' + modelsUrl + ' before installing with --confirm.')
    }
    return this.start({ id, action, source: 'plugin', manifestPath: path && resolve(path), dispose })
  }

  busy() {
    const taskId = this.pluginTaskId ?? this.pendingPlugin?.taskId
    return new KernelError('CONFLICT', 'A change is already running or waiting for restart', taskId ? { taskId } : {})
  }

  async preparePlugin(input, job, signal, state) {
    const { id, action, manifestPath } = input
    const progress = (message, step) => {
      state.progress = step
      job.updateProgress(message)
    }
    let prepared
    try {
      this.pluginError = undefined
      progress('Preparing plugin change', { phase: 'preparing' })
      const { preparePluginDelivery } = await import('./plugin-delivery.mjs')
      if (action !== 'install') await this.receipt.record(input, 'INTERRUPTED')
      prepared = await preparePluginDelivery({ id, action, manifestPath, signal, progress,
        directory: this.settingsDir, storePath: this.storePath, releaseTag: this.releaseTag,
        pluginRelease: this.pluginRelease, repository: this.repository, fetcher: this.fetcher,
        onStage: stage => this.receipt.record(input, 'INTERRUPTED', stage) })
      signal.throwIfAborted()
      state.committing = true
      progress('Prepared. Exit ivoraige to apply the change.', { phase: 'prepared' })
      this.pendingPlugin = { id, action, taskId: this.pluginTaskId, prepared }
      return { id, action, restartRequired: true }
    } catch (error) {
      await prepared?.dispose().catch(() => {})
      await this.receipt.clear().catch(() => {})
      state.errorCode = signal.aborted ? 'CANCELED' : pluginFailureCode(error)
      if (!signal.aborted) this.pluginError = { id, action, code: state.errorCode }
      state.progress = { phase: signal.aborted ? 'canceled' : 'failed' }
      throw error
    } finally {
      // The browser upload belongs to the operation only after admission.
      // A CLI package path is caller-owned and never gets a disposer.
      try { await input.dispose?.() } catch { /* already detached from preparation */ }
      this.pluginTaskId = undefined
    }
  }

  async applyPending() {
    if (!this.pendingPlugin) return
    const { id, action, prepared } = this.pendingPlugin
    this.pendingPlugin = undefined
    try {
      await prepared.apply({ verifyRuntime: true })
      this.activationResult = { id, action, applied: true }
      await this.receipt.clear().catch(() => {})
    } catch (error) {
      const code = pluginFailureCode(error)
      this.activationResult = { id, action, applied: false, code }
      // A failed activation must not strand a closed store's writer lease.
      // If persisting the reason fails, the interrupted receipt remains.
      await this.receipt.record({ id, action }, code).catch(() => {})
    } finally {
      await prepared.dispose().catch(() => {})
    }
  }

  hasActivity() {
    return [...this.tasks.keys()].some(taskId => !terminal.has(this.jobs.get(taskId).status))
  }

  start(input) {
    if (this.closing) throw new KernelError('PRECONDITION_FAILED', 'Host is draining', { reason: 'host-draining' })
    if (this.pendingPlugin || this.hasActivity()) throw this.busy()
    const controller = new AbortController()
    const state = { restartRequired: false, result: null, error: null, committing: false }
    const plugin = input.source === 'plugin'
    if (plugin) Object.assign(state, { pluginId: input.id, action: input.action, progress: { phase: 'preparing' } })
    let taskId
    try {
      taskId = this.jobs.start({ kind: 'component-install',
        label: plugin ? `${input.action} ${input.id}` : `Install ${input.id} ${input.platform}/${input.arch}`,
        run: job => ({ cancel: () => controller.abort(),
          done: this.runInstall(input, job, controller.signal, state) }) })
    } catch (error) {
      // Pinned DSH jobs-local start() exposes only a plain Error for saturation.
      // Keep this upstream message dependency covered by the real job-limit test.
      if (/background job limit reached/.test(error.message)) {
        throw new KernelError('CONFLICT', 'Wait for the active task before installing a component')
      }
      throw error
    }
    this.tasks.set(taskId, state)
    if (plugin) this.pluginTaskId = taskId
    this.changed(taskId)
    return { taskId }
  }

  changed(taskId) {
    this.ctx.emit('ivoraige/component-event', { type: 'component.changed',
      data: { componentId: this.tasks.get(taskId)?.pluginId ?? 'babeldoc', ...(taskId ? { taskId } : {}) } })
  }

  async runInstall(input, job, signal, state) {
    try {
      const result = input.source === 'plugin'
        ? await this.preparePlugin(input, job, signal, state) : await this.performInstall(input, job, signal, state)
      state.result = result
      state.restartRequired = result.restartRequired
      return { status: 'completed', result }
    } catch (error) {
      state.error = input.source === 'plugin' ? state.errorCode : signal.aborted ? 'Installation canceled' :
        error instanceof KernelError ? error.message : error.code === 'ENOENT' ?
          '找不到组件清单、归档或启动程序，请检查包是否完整以及路径是否正确。' :
          error.code === 'ENOSPC' ? '磁盘空间不足，请释放空间后重试安装。' :
          error instanceof SyntaxError ? '组件清单不是有效的 JSON，请重新下载完整的组件包。' :
          'Component installation failed'
      return { status: signal.aborted ? 'killed' : 'failed', detail: state.error }
    }
  }

  async performInstall(input, job, signal, state) {
    await mkdir(this.directory, { recursive: true })
    job.updateProgress('正在读取组件清单')
    let manifest, release
    if (input.source === 'local') manifest = await loadManifest(input.manifestPath)
    else ({ manifest, release } = await this.release(signal))
    const component = findComponent(manifest, input)
    const installed = await this.getInstalledPdf()
    if (installed && compareBuild(component.version, installed.version) < 0) {
      throw new KernelError('PRECONDITION_FAILED',
        `Cannot downgrade PDF component from ${installed.version} to ${component.version}; install the same or a newer version`)
    }
    const root = join(this.directory, 'versions', component.id, component.version,
      `${component.platform}-${component.arch}`)
    const stage = await mkdtemp(join(this.directory, '.install-'))
    try {
      const extracted = await stageComponent({ stage, component, manifestPath: input.manifestPath,
        release, repository: this.repository, fetcher: this.fetcher, signal,
        progress: value => job.updateProgress(value) })
      await inspectComponent(extracted, component)
      if (signal.aborted) throw signal.reason ?? new Error('Canceled')
      state.committing = true
      job.updateProgress('正在保存安装配置，此时无法取消')
      await mkdir(dirname(root), { recursive: true })
      let backup = null
      let published = false
      try {
        try {
          await stat(root)
          const candidate = `${root}.replaced-${randomUUID()}`
          try { await publishDirectory(root, candidate) } catch (error) {
            if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) {
              throw new KernelError('PRECONDITION_FAILED',
                'The existing PDF component is in use; restart the application and retry repair')
            }
            throw error
          }
          backup = candidate
        } catch (error) { if (error.code !== 'ENOENT') throw error }
        await publishDirectory(extracted, root)
        published = true
        const revision = this.ctx.settings.describe().find(row => row.ns === COMPONENT_SETTINGS_NS)?.revision
        if (revision === undefined) throw new Error('Component settings are not registered in the DSH profile')
        await this.ctx.settings.mutate(COMPONENT_SETTINGS_NS,
          [{ op: 'set', path: ['installedPdf'], value: root }], revision)
      } catch (error) {
        try {
          if (published) await rm(root, { recursive: true, force: true })
          if (backup) await publishDirectory(backup, root)
        } catch (rollbackError) {
          throw new KernelError('UPSTREAM_FAILURE',
            'Component activation failed and the previous version could not be restored automatically',
            { previousVersionBackup: backup }, { cause: rollbackError })
        }
        throw error
      }
      let cleanupWarning
      if (backup) {
        try { await rm(backup, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) }
        catch { cleanupWarning = 'Previous component files could not be removed' }
      }
      job.updateProgress('安装完成，重启后启用 PDF')
      return { installed: { id: component.id, version: component.version,
        platform: component.platform, arch: component.arch }, restartRequired: true,
        ...(cleanupWarning ? { cleanupWarning } : {}) }
    } finally { await rm(stage, { recursive: true, force: true }) }
  }

  getTask(taskId) {
    const state = this.tasks.get(taskId)
    if (!state) throw new KernelError('NOT_FOUND', 'Component installation task not found')
    const job = this.jobs.get(taskId)
    return { taskId, state: job.status, progress: job.progress ?? null, result: state.result,
      error: state.error, restartRequired: state.restartRequired,
      ...(state.pluginId && { pluginId: state.pluginId, action: state.action, ...state.progress,
        ...(state.errorCode && { errorCode: state.errorCode }) }) }
  }

  cancel(taskId) {
    if (!this.tasks.has(taskId)) throw new KernelError('NOT_FOUND', 'Component installation task not found')
    const job = this.jobs.get(taskId)
    if (terminal.has(job.status)) return this.getTask(taskId)
    if (this.tasks.get(taskId).committing) {
      throw new KernelError('CONFLICT', 'Component activation is finishing; wait for the task to complete')
    }
    this.jobs.kill(taskId, undefined, 'canceled')
    return this.getTask(taskId)
  }

  stopAccepting() { this.closing = true }

  async close({ deadline } = {}) {
    this.stopAccepting()
    if (this.drained) return
    if (!this.closeTask) this.closeTask = this.drain(deadline).then(() => { this.drained = true }).finally(() => {
      this.closeTask = null
    })
    await waitForDeadline(this.closeTask, deadline)
  }

  async drain(deadline) {
    for (const taskId of this.tasks.keys()) {
      const job = this.jobs.get(taskId)
      if (!terminal.has(job.status) && !this.tasks.get(taskId).committing) {
        this.jobs.kill(taskId, undefined, 'application closing')
      }
    }
    await Promise.all([...this.tasks.keys()].map(taskId =>
      waitForJob(this.jobs, taskId, deadline?.remainingMs() ?? 30_000)))
  }
}
