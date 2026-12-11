import { z } from '../dist/dsh.mjs'

const id = z.string().min(1).max(160)
const p = { projectId: id }
const w = { ...p, workflowId: id }
const r = { ...p, runId: id }
const confirmation = { confirmedExternal: z.boolean().optional() }
const targets = z.array(id).max(40).optional()
const input = schema => z.object(schema).strict()
const object = z.record(z.string(), z.unknown())
const wrapped = key => z.object({ [key]: object }).strict()
const list = schema => z.array(schema)
const t = { ...p, templateId: id }
const spec = {
  listProjectWorkflowTemplates: [input(p), z.object({ templates: list(object) }), async (host, x) =>
    ({ templates: await host.flows.listTemplates(x.projectId) })],
  getProjectWorkflowTemplate: [input({ ...t, revisionId: id.optional() }), wrapped('template'), async (host, x) =>
    ({ template: await host.flows.getTemplate(x.projectId, x.templateId, x.revisionId) })],
  saveProjectWorkflowTemplate: [input({ ...w, workflowRevisionId: id.optional(), templateId: id.optional(),
    expectedRevisionId: id.optional(), name: id }), wrapped('template'), async (host, { projectId, ...x }) =>
    ({ template: await host.flows.saveTemplate(projectId, x) })],
  instantiateProjectWorkflowTemplate: [input({ ...t, revisionId: id.optional(), name: id, parameters: object.optional() }),
    wrapped('workflow'), async (host, { projectId, ...x }) => ({ workflow: await host.flows.instantiateTemplate(projectId, x) })],
  listProjectWorkflowCapabilities: [input(p), z.object({ capabilities: list(object) }), (host, x) =>
    host.flows.catalog(x.projectId).then(capabilities => ({ capabilities }))],
  listProjectWorkflows: [input(p), z.object({ workflows: list(object), runs: list(object) }), (host, x) =>
    host.flows.list(x.projectId)],
  getProjectWorkflow: [input({ ...w, revisionId: id.optional() }), wrapped('workflow'), async (host, x) =>
    ({ workflow: await host.flows.getWorkflow(x.projectId, x.workflowId, x.revisionId) })],
  saveProjectWorkflow: [input({ ...p, workflowId: id.optional(), expectedRevisionId: id.optional(), name: id, definition: object }),
    wrapped('workflow'), async (host, { projectId, ...x }) => ({ workflow: await host.flows.save(projectId, x) })],
  planProjectWorkflow: [input({ ...p, workflowId: id.optional(), revisionId: id.optional(), definition: object.optional(), targets }),
    wrapped('plan'), async (host, { projectId, workflowId, revisionId, definition, targets }) =>
      ({ plan: await host.flows.plan(projectId, { targets, definition: definition ??
        (await host.flows.getWorkflow(projectId, workflowId, revisionId)).revision.definition }) })],
  startProjectWorkflowRun: [input({ ...w, revisionId: id.optional(), idempotencyKey: id.optional(), inputs: object,
    targets, ...confirmation }), wrapped('run'), async (host, { projectId, ...x }) => ({ run: await host.start(projectId, x) })],
  getProjectWorkflowRun: [input(r), wrapped('run'), async (host, x) => ({ run: await host.get(x.projectId, x.runId) })],
  resumeProjectWorkflowRun: [input({ ...r, ...confirmation }), wrapped('run'), async (host, { projectId, runId, ...x }) =>
    ({ run: await host.resume(projectId, runId, x) })],
  cancelProjectWorkflowRun: [input(r), wrapped('run'), async (host, x) => ({ run: await host.cancel(x.projectId, x.runId) })],
  retryProjectWorkflowStep: [input({ ...r, stepId: id, ...confirmation }), wrapped('run'), async (host, { projectId, runId, ...x }) =>
    ({ run: await host.retry(projectId, runId, x) })],
  decideProjectWorkflowStep: [input({ ...r, stepId: id, choice: id, ...confirmation }), wrapped('run'),
    async (host, { projectId, runId, ...x }) => ({ run: await host.decide(projectId, runId, x) })],
}

export const ProjectOperations = {
  inject: ['ivoraige.projectWorkflow', 'ivoraige.operationCatalog'],
  apply(ctx) {
    const catalog = ctx.get('ivoraige.operationCatalog')
    const service = ctx.get('ivoraige.projectWorkflow')
    for (const [id, [inputSchema, resultSchema, handler]] of Object.entries(spec)) {
      ctx.effect(() => catalog.register({ id, inputSchema, resultSchema, ownerOnly: true,
        requires: ['ivoraige.projectWorkflow'], handler: value => handler(service, value) }))
    }
  },
}
