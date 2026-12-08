import { Service, DshSchema as z } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'
import { DEFAULT_TRANSLATION_TIMEOUT_MS, MAX_TRANSLATION_TIMEOUT_MS, isTranslationTimeout } from './request-timeout.mjs'

export const RUNTIME_SETTINGS_NS = 'ivoraige-runtime'
const INHERIT = 0 // DSH profile applies a numeric default on reset; never used as a timer.

export class RuntimeSettings extends Service {
  static inject = ['settings', 'ivoraige.settingsPages']
  static Config = z.object({ translationTimeoutMs: z.number().min(0).max(MAX_TRANSLATION_TIMEOUT_MS).default(INHERIT).volatile() })

  constructor(ctx, config) {
    super(ctx, 'ivoraige.runtimeSettings')
    this.config = config
    ctx.effect(() => ctx.get('ivoraige.settingsPages').register({ id: 'runtime', label: '全局运行', order: 11 }))
  }

  resolveTimeout() {
    const configured = this.config.translationTimeoutMs.get()
    return isTranslationTimeout(configured)
      ? { timeoutMs: configured, timeoutSource: 'global' }
      : { timeoutMs: DEFAULT_TRANSLATION_TIMEOUT_MS, timeoutSource: 'built-in' }
  }

  get() {
    const { timeoutMs, timeoutSource } = this.resolveTimeout()
    const form = this.ctx.settings.describe({ redactSecrets: true }).find(row => row.ns === RUNTIME_SETTINGS_NS)
    if (!form) throw new KernelError('COMPONENT_MISSING', 'DSH runtime settings are unavailable')
    return { revision: form.revision,
      translationTimeout: { overrideMs: timeoutSource === 'global' ? timeoutMs : null, effectiveMs: timeoutMs,
        source: timeoutSource, builtInMs: DEFAULT_TRANSLATION_TIMEOUT_MS, maximumMs: MAX_TRANSLATION_TIMEOUT_MS } }
  }

  async update({ timeoutMs, revision }) {
    if (timeoutMs !== null && !isTranslationTimeout(timeoutMs))
      throw new KernelError('INVALID_ARGUMENT', 'Translation timeout is outside the runtime timer range')
    try {
      await this.ctx.settings.mutate(RUNTIME_SETTINGS_NS,
        [{ op: 'set', path: ['translationTimeoutMs'], value: timeoutMs ?? INHERIT }], revision)
    } catch (error) {
      if (error?.name === 'SettingsConflictError' && error.code === 'SETTINGS_CONFLICT')
        throw new KernelError('CONFLICT', 'Runtime settings changed',
          { expected: error.expected, actual: error.actual }, { cause: error })
      if (error?.name === 'ValidationError')
        throw new KernelError('INVALID_ARGUMENT', 'Invalid runtime settings', {}, { cause: error })
      throw error
    }
    return this.get()
  }
}
