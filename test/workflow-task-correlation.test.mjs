import './fixtures/host-test-env.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.mjs'
import { inspectRetentionDomain } from '../src/retention-domain.mjs'
import { parameters, taskView } from '../src/protocol.mjs'

const translateAttempt = { runId: 'flow-run.example', stepId: 'translate', attemptId: 'flow-attempt.translation' }
const exportAttempt = { runId: translateAttempt.runId, stepId: 'save.output', attemptId: 'flow-attempt.output' }

test('workflow Tasks leave a durable correlation, do not auto-redispatch and prevent generic resume', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-workflow-correlation-'))
  const store = join(root, 'records.sqlite')
  let app
  t.after(async () => { await app?.dispose(); await rm(root, { recursive: true, force: true }) })
  const reopen = async () => {
    app = await createApp({ store, artifactsDir: join(root, 'artifacts') })
    await app.tasks.ready
    // Keep both admitted writes queued at the pre-linking crash edge. The real
    // Tasks and Records paths still persist the task and recover it on reopen.
    app.tasks.schedule = () => {}
  }
  await reopen()
  const project = await app.records.createProject('Workflow')
  const another = await app.records.createProject('Other workflow')
  const { document } = await app.records.importDocument({ content: 'Source text.', format: 'txt' },
    { sourceId: 'workflow:test', language: 'en', origin: 'manual', projectId: project.id })
  assert.equal(inspectRetentionDomain(store).version, 4)
  const tr = await app.tasks.submit(document.id, { targetLang: 'zh', mode: 'direct', workflowAttempt: translateAttempt })
  const exp = await app.tasks.exportDocument(document.id, { contentMode: 'source', outputs: [{ format: 'md' }],
    workflowAttempt: exportAttempt })
  assert.equal(inspectRetentionDomain(store).version, 6)
  await assert.rejects(app.tasks.submit(document.id, { targetLang: 'zh', mode: 'direct', workflowAttempt: translateAttempt }),
    error => error.code === 'CONFLICT' && error.details.taskId === tr.taskId)
  await assert.rejects(app.records.updateTask(tr.taskId, current => ({ ...current, workflowAttempt: exportAttempt })),
    { code: 'INVALID_ARGUMENT' })
  await assert.rejects(app.records.updateTask(exp.taskId, current => ({ ...current, workflowAttempt: translateAttempt })),
    { code: 'INVALID_ARGUMENT' })
  assert.equal(parameters.translate.safeParse({ docId: document.id, targetLang: 'zh', workflowAttempt: translateAttempt }).success, false)
  assert.equal(parameters.exportDocument.safeParse({ docId: document.id, outputs: [{ format: 'md' }], workflowAttempt: exportAttempt }).success, false)
  assert.equal(parameters.resumeTask.safeParse({ taskId: tr.taskId, workflowAttempt: translateAttempt }).success, false)
  assert.deepEqual(taskView(app.records.getTask(tr.taskId)).workflowAttempt, translateAttempt)

  await app.dispose()
  app = null
  await reopen()
  const tasks = app.records.listProjectTasks(project.id)
  const correlation = attempt => tasks.find(task => task.workflowAttempt?.attemptId === attempt.attemptId)
  assert.equal(correlation(translateAttempt).id, tr.taskId)
  assert.equal(correlation(exportAttempt).id, exp.taskId)
  assert.equal(app.records.listProjectTasks(another.id).length, 0)
  for (const task of [tr, exp]) {
    assert.equal(app.records.getTask(task.taskId).state, 'paused')
    const isWorkflowGuard = error => error.code === 'PRECONDITION_FAILED' && error.details.reason === 'workflow-resume-required'
    await assert.rejects(app.tasks.resume(task.taskId), isWorkflowGuard)
    await assert.rejects(app.tasks.resume(task.taskId, { workflowAttempt: {
      ...translateAttempt, attemptId: 'flow-attempt.not-authorized',
    } }), isWorkflowGuard)
    assert.equal(app.records.getTask(task.taskId).state, 'paused')
    assert.equal(app.records.getTask(task.taskId).stats.llmCalls, 0)
  }
  const authorizedResume = await app.tasks.resume(tr.taskId, { workflowAttempt: translateAttempt })
  assert.equal(authorizedResume.state, 'queued')
  await app.tasks.cancel(tr.taskId)
})
