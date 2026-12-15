import { randomUUID } from 'node:crypto'
import { KernelError } from './errors.mjs'
import { z } from '../dist/dsh.mjs'
import { inspectTerms } from './document-terms.mjs'
import { paginate } from './protocol.mjs'

const id = z.string().min(1).max(240)
const object = z.record(z.string(), z.unknown())
const p = { projectId: id }
const wrap = key => z.object({ [key]: object }).strict()
const doc = { ...p, docId: id, targetLang: z.string().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/).refine(s => s !== 'auto') }
// Page through the same inspected snapshot; applying a report still revalidates
// its review or refresh key against the live terms and revisions.
const reportCaches = new WeakMap()
function reportPage(terms, input) {
  let cache = reportCaches.get(terms)
  if (!cache) reportCaches.set(terms, cache = new Map())
  const scope = JSON.stringify([input.projectId, input.docId, input.targetLang])
  const { scanId = randomUUID() } = input
  let entry = cache.get(scanId)
  if (input.scanId && entry?.scope !== scope)
    throw new KernelError('CONFLICT', 'This terminology check expired. Check again.')
  if (!entry) entry = { scope, report: inspectTerms(terms, input) }
  cache.delete(scanId)
  cache.set(scanId, entry)
  if (cache.size > 6) cache.delete(cache.keys().next().value)
  return { ...entry.report, ...paginate(entry.report.items, input), scanId }
}
const operations = {
  inspectDocumentTerms: [{ ...doc, scanId: id.optional(), cursor: z.string().optional(), limit: z.number().int().min(1).max(50).default(12) },
    z.object({ items: z.array(object), total: z.number(), flagged: z.number(), partial: z.boolean(),
      canSetContext: z.boolean(), chapters: z.number(), reviewKey: id, scanId: id, refresh: object, nextCursor: z.string().optional() }),
    reportPage],
  confirmDocumentTerm: [{ ...doc, reviewKey: id, source: id, target: z.string().trim().min(1).max(240),
    scope: z.enum(['source', 'project']) }, z.object({ libraryId: id, revisionId: id, entryId: id }),
    (terms, input) => terms.confirmDocumentTerm(input)],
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
