// SPDX-License-Identifier: MIT
import { getBuiltinModels, z } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'
import { trialSamples } from './setup-samples.mjs'

const id = z.string().min(1)
const revision = z.number().int().nonnegative()
const tokens = z.number().int().positive().nullable()
const inputSchema = z.object({
  modelRef: z.object({ connectionId: id, model: id }).strict(),
  sampleId: z.enum(trialSamples.map(sample => sample.id)),
  confirmed: z.literal(true), routesRevision: revision, selectedRevision: revision,
}).strict()

// No document, template, project context, editor preference or task is needed.
// Resolve exactly the saved pair the user saw, including non-default services.
async function trial(ctx, input, signal) {
  const settings = ctx.get('ivoraige.modelSettings')
  const model = ctx.get('ivoraige.translationModel')
  const verifyConfiguration = () => {
    const forms = settings.referenceForms()
    settings.assertReferenceRevisions(input, forms)
    return forms
  }
  // Serialize selection with settings writes, not the network round trip.
  // generateText checks the revisions on both sides of DSH's provider snapshot.
  const selected = await ctx.get('ivoraige.operations').withModelAdmission(() => {
    const { providers } = verifyConfiguration()
    const selection = model.freezeAdmission({ modelRef: input.modelRef })
    const route = providers[selection.provider]
    const models = route.models?.length ? route.models : getBuiltinModels(selection.provider)
    const limit = route.modelOverrides?.[selection.model]?.maxTokens ??
      models.find(item => item.id === selection.model)?.maxTokens
    return { ...selection, maxTokens: Math.min(limit ?? 512, 512) }
  })
  const { sourceLang, targetLang, sourceText } = trialSamples.find(row => row.id === input.sampleId)
  let result
  try {
    signal.throwIfAborted()
    result = await model.generateText({
      provider: selected.provider, model: selected.model, signal, verifyConfiguration,
      timeoutMs: Math.min(selected.timeoutMs, 30000), maxTokens: selected.maxTokens,
      system: 'Translate sourceText from sourceLang into targetLang. Return only the translation.',
      payload: { sourceLang, targetLang, sourceText },
    })
  } catch (error) {
    if (error instanceof KernelError && (error.code === 'CONFLICT' ||
        ['rate-limited', 'upstream-timeout'].includes(error.details?.reason))) throw error
    // Do not forward a provider response, credential or route in diagnostics.
    throw new KernelError('UPSTREAM_FAILURE', 'Sample translation failed', {
      stage: 'model', ...(signal.aborted ? { canceled: true } : {}),
    })
  }
  verifyConfiguration()
  const text = result.text.trim()
  if (text === sourceText || text.length > 2048 || text.includes('"sourceText"'))
    throw new KernelError('UPSTREAM_FAILURE', 'No usable sample translation', { stage: 'model' })
  return { text, tokens: result.tokens }
}

export const ModelTrial = {
  inject: ['ivoraige.operationCatalog', 'ivoraige.operations', 'ivoraige.modelSettings', 'ivoraige.translationModel'],
  apply(ctx) {
    ctx.effect(() => ctx.get('ivoraige.operationCatalog').register({
      id: 'trialTranslation', ownerOnly: true, cancellable: 'request',
      requires: ['ivoraige.modelSettings', 'ivoraige.translationModel'],
      inputSchema, resultSchema: z.object({ text: id, tokens: z.object({ input: tokens, output: tokens }).strict() }).strict(),
      handler: (input, { signal }) => trial(ctx, input, signal),
    }))
  },
}
