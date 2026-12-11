import { DshLocale, Service } from '../dist/dsh.mjs'

export const LOCALE_NS = DshLocale.LOCALE_SETTINGS_NAMESPACE

export class InterfaceLocale extends Service {
  static inject = ['settings', 'ivoraige.settingsPages']
  static Config = DshLocale.Config

  constructor(ctx, config) {
    super(ctx, 'ivoraige.interfaceLocale')
    this.preference = config.preference
    DshLocale.apply(ctx)
    ctx.effect(() => ctx.get('ivoraige.settingsPages').register({
      id: 'general', label: '通用', labels: { en: 'General', zh: '通用' }, order: 0,
    }))
  }

  get() {
    return { preference: this.preference.get() ?? null }
  }

  async update({ preference }) {
    const path = [DshLocale.LOCALE_PREFERENCE_FIELD]
    await this.ctx.settings.mutate(LOCALE_NS, [preference === null
      ? { op: 'unset', path } : { op: 'set', path, value: preference }])
    return this.get()
  }
}
