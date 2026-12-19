// SPDX-License-Identifier: MIT
import { Service } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'

// DSH owns the pi-ai route, model resolution, prepared call and stream
// lifetime. For an exact public connection only, use its documented wire
// format at the DSH waterfall, before pi-ai resolves any ambient credentials.
export class PublicModels extends Service {
  static inject = ['llm', 'ivoraige.modelSettings']

  constructor(ctx, { presets }) {
    super(ctx, 'ivoraige.publicModels')
    this.settings = ctx.get('ivoraige.modelSettings')
    this.presets = presets
    ctx.on('llm/stream', (options, next) => {
      const { provider, model } = options
      const preset = this.match(provider, model)
      return preset ? preset.stream(options) : next()
    })
  }

  list() { return this.presets.map(item => ({ ...item.descriptor })) }

  match(connectionId, model) {
    const connection = this.settings.connection(connectionId)
    if (!connection.explicit) return null
    const candidate = this.presets.find(item => item.descriptor.id === connection.provider &&
      item.descriptor.model === model)
    if (!candidate) return null
    const route = this.settings.referenceForms().providers[connectionId]
    return route?.api === candidate.defaults.api && route.baseURL === candidate.defaults.baseURL &&
      !route.apiKeyEnv && !Object.keys(route.headers ?? {}).length &&
      route.models?.some(entry => entry.id === model) ? candidate : null
  }

  async select({ presetId, routesRevision, selectedRevision }) {
    const preset = this.presets.find(item => item.descriptor.id === presetId)
    if (!preset) throw new KernelError('INVALID_ARGUMENT', 'Unknown public model preset')
    const forms = this.settings.referenceForms()
    const revisions = { routesRevision, selectedRevision }
    this.settings.assertReferenceRevisions(revisions, forms)
    const { model } = preset.descriptor
    const selected = this.settings.resolve()
    // A failed second DSH write may already have saved a usable route.
    // Prefer the current match; never repoint an unrelated connection.
    const matches = Object.keys(forms.providers).filter(id => this.match(id, model) === preset)
    const provider = matches.includes(selected?.provider) ? selected.provider : matches[0]
    if (provider && selected?.provider === provider && selected.model === model) return this.settings.get()
    return this.settings.update(provider
      ? { provider, model, selectOnly: true, ...revisions }
      : { ...preset.defaults, newConnection: true, ...revisions })
  }
}
