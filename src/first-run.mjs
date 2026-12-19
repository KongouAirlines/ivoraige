import { randomUUID } from 'node:crypto'
import { Service, DshSchema as z } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'
import { firstRunChoices } from './first-run-choices.mjs'

export const FIRST_RUN_NS = 'ivoraige-first-run'
const leaseMs = 45_000

// Only the current screen and display preferences belong to the profile.
// A window has to claim the live host again after a crash or a restart.
export class FirstRun extends Service {
  static inject = ['settings']
  static Config = z.object(Object.fromEntries(Object.entries(firstRunChoices).map(([key, values]) =>
    [key, z.union(values.map(value => z.const(value))).default(values[0]).volatile()])))

  constructor(ctx, config) {
    super(ctx, 'ivoraige.firstRun')
    this.config = config
    this.epoch = randomUUID()
    this.queue = Promise.resolve()
  }

  active() {
    if (!this.lease || this.lease.expires <= Date.now()) return null
    const { subscriptionId, windowId } = this.lease
    // A closing browser cannot always retry a stale CSRF write. A paired
    // window's state stream is a second, independent sign of liveness.
    if (subscriptionId && !this.ctx.get('ivoraige.events')?.hasOwnerSession(subscriptionId)) return null
    return windowId
  }

  version() {
    const form = this.ctx.settings.describe({ redactSecrets: true }).find(row => row.ns === FIRST_RUN_NS)
    if (!form) throw new KernelError('COMPONENT_MISSING', 'First-run settings are unavailable')
    return { revision: this.epoch + ':' + form.revision, formRevision: form.revision }
  }

  get() {
    return { ...Object.fromEntries(Object.keys(firstRunChoices).map(key => [key, this.config[key].get()])),
      revision: this.version().revision, busy: !!this.active(),
      translated: this.ctx.get('ivoraige.records')?.hasDirectTranslation() ?? null }
  }

  update(command) {
    // Serialize lease changes with the asynchronous profile commit. A late
    // release/heartbeat from a closed tab cannot affect its successor.
    const pending = this.queue.then(() => this.apply(command))
    this.queue = pending.catch(() => {})
    return pending
  }

  async apply({ action, windowId, subscriptionId, revision, changes }) {
    const active = this.active()
    if (action === 'release') {
      if (this.lease?.windowId === windowId) this.lease = null
      return this.get()
    }
    const owns = active && active === windowId
    if ((action === 'claim' && active && !owns) || (action === 'renew' && !owns) ||
        (action === 'save' && ('setup' in changes || 'tour' in changes) && !owns)) {
      throw new KernelError('CONFLICT', 'Reopen the introduction from the active window', { reason: 'window' })
    }
    if (action === 'claim' || action === 'renew') {
      if (subscriptionId && !this.ctx.get('ivoraige.events')?.hasOwnerSession(subscriptionId))
        throw new KernelError('CONFLICT', 'Reconnect the workbench before continuing', { reason: 'window' })
      this.lease = { windowId, expires: Date.now() + leaseMs,
        subscriptionId: subscriptionId ?? (owns ? this.lease.subscriptionId : undefined) }
      return this.get()
    }
    const version = this.version()
    const conflict = () => new KernelError('CONFLICT', 'First-run progress changed. Reload before continuing.',
      { reason: 'progress', actual: this.version().revision })
    if (revision !== version.revision) throw conflict()
    const edits = Object.entries(changes).filter(([key, value]) => this.config[key].get() !== value)
      .map(([key, value]) => ({ op: 'set', path: [key], value }))
    try {
      if (edits.length) await this.ctx.settings.mutate(FIRST_RUN_NS, edits, version.formRevision)
    } catch (error) {
      if (error?.code === 'SETTINGS_CONFLICT') throw conflict()
      throw error
    }
    return this.get()
  }
}
