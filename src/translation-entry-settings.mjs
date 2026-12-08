import { Service, DshSchema as z } from '../dist/dsh.mjs'

export const TRANSLATION_ENTRY_SETTINGS_NS = 'ivoraige-translation-entry'

const EMPTY_REFERENCE = { connectionId: '', model: '' }
const reference = () => z.object({ connectionId: z.string(), model: z.string() })
  .default(EMPTY_REFERENCE).volatile()
const present = value => value?.connectionId && value?.model ? value : null

// Separate from model/credential settings: a page remembering its last choice
// must not change the revision an open model edit relies on.
export class TranslationEntrySettings extends Service {
  static inject = ['settings']
  static Config = z.object({
    mode: z.union([z.const('remember'), z.const('fixed')]).default('remember').volatile(),
    fixed: reference(),
    last: reference(),
  })

  constructor(ctx, config) {
    super(ctx, 'ivoraige.translationEntrySettings')
    this.config = config
  }

  get() {
    return { mode: this.config.mode.get(), fixed: present(this.config.fixed.get()), last: present(this.config.last.get()) }
  }

  async update({ mode, fixed, last }) {
    const changes = [['mode', mode], ['fixed', fixed], ['last', last]]
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => ({ op: 'set', path: [key], value: value ?? EMPTY_REFERENCE }))
    if (changes.length) {
      // DSH applies field edits against the latest document under its existing
      // lock. A last-choice write and a mode change preserve each other's fields.
      await this.ctx.settings.mutate(TRANSLATION_ENTRY_SETTINGS_NS, changes)
    }
    return this.get()
  }
}
