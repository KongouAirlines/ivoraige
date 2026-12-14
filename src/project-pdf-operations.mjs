import { z } from '../dist/dsh.mjs'

const id = z.string().min(1).max(240)
const p = { projectId: id }
const d = { ...p, docId: id }
const data = z.record(z.string(), z.unknown())
const options = {
  getProjectPdfTools: [p, z.object({ tools: data }), async (service, x, signal) =>
    ({ tools: await service.describe({ projectId: x.projectId, signal }) })],
  inspectProjectPdf: [d, z.object({ inspection: data }), async (service, x, signal) =>
    ({ inspection: await service.inspect(x.projectId, x.docId, { signal }) })],
  suggestProjectPdfBookmarks: [{ ...d, tocText: z.string().optional(), tocPages: z.array(z.number()).optional(),
    pageOffset: z.number().optional(), ocrToc: z.boolean().optional(), languages: z.array(z.string()).optional() },
  z.object({ suggestion: data }), async (service, { projectId, docId, ...x }, signal) =>
    ({ suggestion: await service.suggest(projectId, docId, x, { signal }) })],
  runProjectPdfTool: [{ ...d, tool: z.enum(['bookmarks', 'searchable']), entries: z.array(data).optional(),
    replace: z.boolean().optional(), pages: z.array(z.number()).optional(), languages: z.array(z.string()).optional(),
    sourceDigest: z.string().optional() }, z.object({ taskId: id, snapshotId: id }),
  (service, { projectId, docId, ...x }) => service.submit(projectId, docId, x)],
}
export const ProjectPdfOperations = {
  inject: ['ivoraige.projectPdfTools', 'ivoraige.operationCatalog'],
  apply(ctx) {
    const service = ctx.get('ivoraige.projectPdfTools')
    const records = ctx.get('ivoraige.records')
    const catalog = ctx.get('ivoraige.operationCatalog')
    for (const [id, [fields, resultSchema, handle]] of Object.entries(options)) {
      ctx.effect(() => catalog.register({ id, ownerOnly: true, requires: ['ivoraige.projectPdfTools'],
        inputSchema: z.object(fields).strict(), resultSchema,
        cancellable: id === 'runProjectPdfTool' ? 'task' : 'request',
        longRunning: id === 'runProjectPdfTool',
        handler: (x, { signal }) => { records.getProject(x.projectId); return handle(service, x, signal) } }))
    }
  },
}
