import { resolve } from 'node:path'

const dsh = resolve(import.meta.dirname, '../experiments/vendor/deepseek-harness')
const pinnedClient = {
  '@deepseek-ai/dsh-client-locale/client': resolve(dsh, 'packages/client/locale/src/client/index.ts'),
  '@deepseek-ai/schemastery': resolve(dsh, 'vendor/schemastery/src/index.ts'),
  '@deepseek-ai/dsh-client-ui-slots': resolve(dsh, 'packages/client/ui-slots/src/index.ts'),
  '@deepseek-ai/cordis': resolve(dsh, 'vendor/cordis/src/index.ts'),
  '@deepseek-ai/cosmokit': resolve(dsh, 'vendor/cosmokit/src/index.ts'),
}
export const pinnedClientPlugin = { name: 'pinned-dsh-client', setup(builder) {
  // The upstream client entry also exports a renderer plugin. Only its
  // LocaleRuntime is used here. These two UI-only imports must tree-shake out.
  builder.onResolve({ filter: /^\.\/(?:LanguageRow\.tsx|settings-store\.ts)$/ }, args => {
    if (args.importer === pinnedClient['@deepseek-ai/dsh-client-locale/client'])
      return { path: args.path, external: true, sideEffects: false }
  })
  builder.onResolve({ filter: /^@deepseek-ai\// }, args => {
    const path = pinnedClient[args.path]
    if (!path) throw new Error(`Unbundled DSH client dependency: ${args.path}`)
    return { path }
  })
} }
