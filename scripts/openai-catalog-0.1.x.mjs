// Backport chat model data from earendil-works/pi e6282244 into the pi-ai
// 0.87.1 catalog consumed by this DSH revision. Newer native entries win.
// packages/ai/catalog/{providers,families}/openai.ts documents the 272k
// default, tiered pricing, and the models which reject the wire value "none".
const additions = [
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', base: 'gpt-6-astra', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', base: 'gpt-6-astra', input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', base: 'gpt-6-astra', input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', base: 'gpt-6-sol', input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
]

export function extendOpenAiCatalog(catalog) {
  const models = catalog['openai-responses']
  const missing = {}
  for (const { id, name, base, input, output, cacheRead, cacheWrite } of additions) {
    if (Object.hasOwn(models, id)) continue
    const template = models[base]
    if (!template?.thinkingLevelMap || template.contextWindow !== 272_000 || template.maxTokens !== 128_000)
      throw new Error(`OpenAI catalog changed at ${base}; review the 0.1.x model backport`)
    missing[id] = { ...template, id, name, cost: { input, output, cacheRead, cacheWrite,
      tiers: [{ inputTokensAbove: 272_000, input: input * 2, output: output * 1.5,
        cacheRead: cacheRead * 2, cacheWrite: cacheWrite * 2 }] } }
  }
  return { ...catalog, 'openai-responses': { ...missing, ...models } }
}
