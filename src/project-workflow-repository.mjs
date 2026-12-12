import { StorageDomain, z } from '../dist/dsh.mjs'
import { KernelError } from './errors.mjs'

const index = z.record(z.string(), z.unknown())
const projectWorkflows = z.object({
  workflows: index,
  revisions: index,
  runs: index,
  requests: index,
  templates: index.optional(),
  templateRevisions: index.optional(),
}).strict()
const createState = () => ({ workflows: {}, revisions: {}, runs: {}, requests: {} })

// One per-project atomic record permits related changes to (for example) a
// run and its idempotency key to commit together. It lives in the existing
// Owner's SQLite store; the original Records domain and its versions are
// unchanged. No provider payloads or file contents belong in this journal.
export async function openProjectWorkflowRepository(storageDomain, records) {
  const domain = await storageDomain.open(StorageDomain.defineDomain({
    name: 'ivoraige_project_workflows',
    version: 1,
    layout: 'per-record',
    tables: { projects: StorageDomain.domainTable(projectWorkflows) },
  }))
  const table = domain.table('projects')
  const writes = new Map()
  let closed = false
  let closing
  const read = projectId => structuredClone(table.get(projectId) ?? createState())
  function check(projectId) {
    if (closed) throw new KernelError('PRECONDITION_FAILED', 'Project workflow repository is closing')
    records.getProject(projectId)
  }
  return {
    get(projectId) {
      check(projectId)
      return read(projectId)
    },
    async transact(projectId, fn) {
      check(projectId)
      const operation = (writes.get(projectId)?.catch(() => {}) ?? Promise.resolve()).then(async () => {
        const transaction = fn(read(projectId))
        if (transaction && typeof transaction.then === 'function')
          throw new KernelError('INTERNAL', 'Project workflow store requires a synchronous transaction')
        const { state, result } = transaction
        const committed = projectWorkflows.parse(state)
        await table.put(projectId, committed)
        return structuredClone(result)
      })
      writes.set(projectId, operation)
      try { return await operation }
      finally { if (writes.get(projectId) === operation) writes.delete(projectId) }
    },
    close() {
      closed = true
      return closing ??= Promise.allSettled(writes.values()).then(() => domain.close())
    },
  }
}
