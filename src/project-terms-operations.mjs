import { z } from '../dist/dsh.mjs'

const id = z.string().min(1).max(240)
const object = z.record(z.string(), z.unknown())
const p = { projectId: id }
const wrap = key => z.object({ [key]: object }).strict()
const operations = {
  listProjectTermLibraries: [{}, z.object({ libraries: z.array(object) }),
    terms => ({ libraries: terms.listLibraries() })],
  getProjectTermLibrary: [{ libraryId: id, revisionId: id.optional() }, wrap('library'),
    (terms, input) => ({ library: terms.getLibrary(input) })],
  saveProjectTermLibrary: [{ libraryId: id.optional(), expectedRevisionId: id.optional(),
    name: z.string().max(160), entries: z.array(object).max(4000) }, wrap('library'),
  async (terms, input) => ({ library: await terms.saveLibrary(input) })],
  getProjectTerms: [p, wrap('terms'), (terms, input) => ({ terms: terms.getProjectTerms(input) })],
  updateProjectTerms: [{ ...p, expectedSelectionId: id.nullable(), libraryIds: z.array(id).max(100) },
    wrap('terms'), async (terms, input) => ({ terms: await terms.setProjectTerms(input) })],
  buildProjectTermCandidates: [{ ...p, sourceId: z.string().max(32_768), sourceLanguage: id, targetLanguage: id,
    text: z.string().max(1_000_000) }, z.object({ entries: z.array(object), diagnostic: z.string().optional() }),
  (terms, input) => terms.buildCandidates(input)],
}

export const ProjectTermsOperations = {
  inject: ['ivoraige.projectTerms', 'ivoraige.operationCatalog'],
  apply(ctx) {
    const catalog = ctx.get('ivoraige.operationCatalog')
    const store = ctx.get('ivoraige.projectTerms')
    for (const [id, [fields, resultSchema, handler]] of Object.entries(operations)) {
      ctx.effect(() => catalog.register({ id, inputSchema: z.object(fields).strict(), resultSchema,
        ownerOnly: true, requires: ['ivoraige.projectTerms'], handler: value => handler(store, value) }))
    }
  },
}
