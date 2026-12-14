import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { Context, Storage, StorageSqlite, StorageDomain, JobsLocal, LlmRuntime, LlmPiAi, LocalCredentialProvider } from '../dist/dsh.mjs'
import { Records } from '../src/records.mjs'
import { ProjectTerms } from '../src/project-terms.mjs'
import { Outputs } from '../src/outputs.mjs'
import { Parse } from '../src/parse.mjs'
import { TxtSource } from '../src/adapters/txt-source.mjs'
import { Importer } from '../src/import.mjs'
import { Tasks } from '../src/tasks.mjs'
import { TranslationModel } from '../src/translation-model.mjs'
import { PromptLibrary, TRANSLATION_FEATURE } from '../src/prompt-library.mjs'
import { inspectRetentionDomain } from '../src/retention-domain.mjs'

async function open(store, { modelUrl } = {}) {
  const ctx = new Context()
  const gate = inspectRetentionDomain(store)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageSqlite, { path: store })
  await ctx.plugin(StorageDomain, { backend: 'sqlite' })
  await ctx.plugin(Records, { storageVersion: gate.version, activateRetention: gate.activateRetention,
    activatePromptTrace: gate.activatePromptTrace, activateProjects: gate.activateProjects,
    activateDirectTranslation: gate.activateDirectTranslation, activateProjectTerms: gate.activateProjectTerms })
  await ctx.plugin(ProjectTerms)
  if (modelUrl) {
    await ctx.plugin(Outputs)
    await ctx.plugin(Parse)
    await ctx.plugin(TxtSource)
    await ctx.plugin(Importer)
    await ctx.plugin(JobsLocal, { maxConcurrentJobsPerOwner: 1 })
    await ctx.plugin(LocalCredentialProvider, { path: store + '.credentials', watch: false })
    await ctx.get('credentials').set('IVORAIGE_TERM_TEST_KEY', 'fixture-local-only')
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, { providers: { local: { apiKeyEnv: 'IVORAIGE_TERM_TEST_KEY', api: 'openai-completions',
      baseURL: modelUrl, models: [{ id: 'term-test', contextWindow: 8192, maxTokens: 512 }] } } })
    await ctx.plugin(PromptLibrary)
    await ctx.plugin(TranslationModel, { provider: 'local', model: 'term-test', timeoutMs: 8_000 })
    await ctx.plugin(Tasks)
  }
  return { ctx, records: ctx.get('ivoraige.records'), terms: ctx.get('ivoraige.projectTerms'),
    tasks: ctx.get('ivoraige.tasks'), model: ctx.get('ivoraige.translationModel'), prompts: ctx.get('ivoraige.prompts') }
}

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-project-terms-'))
  const store = join(dir, 'records.sqlite')
  let ctx, records, terms
  t.after(async () => {
    await ctx?.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  async function restart() {
    await ctx?.fiber.dispose()
    ;({ ctx, records, terms } = await open(store))
    return { records, terms }
  }
  return { ...await restart(), restart }
}

const langs = { sourceLanguage: 'en', targetLanguage: 'zh-CN' }
const general = (source, target, extra = {}) => ({ source, target, ...langs, category: 'general',
  status: 'confirmed', ...extra })
const book = (source, target, extra = {}) => ({ ...general(source, target), category: 'specialized',
  scope: { sourceId: 'book-A' }, ...extra })
const resolve = (terms, frozen, text, context = {}) => terms.resolveTerms({ frozen, text, ...langs, ...context })

test('project attachment has optimistic updates, survives owner reopen and keeps historical library versions', async t => {
  const w = await workspace(t)
  const first = await w.records.createProject('First project')
  const second = await w.records.createProject('Independent project')
  const l = await w.terms.saveLibrary({ name: 'Physics', entries: [general('lens', '透镜'), general('curve', '曲线')] })
  const s = await w.terms.setProjectTerms({ projectId: first.id, libraryIds: [l.libraryId] })
  const historic = w.terms.freezeProject({ projectId: first.id })
  assert.deepEqual(w.terms.freezeProject({ projectId: second.id }).libraries, [])
  assert.throws(() => w.terms.freezeProject({ projectId: 'missing' }), { code: 'NOT_FOUND' })
  await assert.rejects(w.terms.setProjectTerms({ projectId: first.id, libraryIds: [] }), { code: 'CONFLICT' })
  assert.throws(() => w.terms.setProjectTerms({ projectId: first.id, expectedSelectionId: s.selectionId,
    libraryIds: [l.libraryId, l.libraryId] }), { code: 'INVALID_ARGUMENT' })
  const next = await w.terms.saveLibrary({ libraryId: l.libraryId, expectedRevisionId: l.revisionId,
    name: l.name, entries: [l.entries[0], { ...l.entries[1], target: '弯曲' }] })
  await assert.rejects(w.terms.saveLibrary({ libraryId: l.libraryId, expectedRevisionId: l.revisionId,
    name: l.name, entries: [] }), { code: 'CONFLICT' })

  const { terms } = await w.restart()
  assert.equal(terms.listLibraries()[0].confirmedCount, 2)
  const fresh = terms.freezeProject({ projectId: first.id })
  assert.equal(fresh.libraries[0].revisionId, next.revisionId)
  assert.equal(resolve(terms, historic, 'a curve').terms[0].target, '曲线')
  assert.equal(resolve(terms, fresh, 'a curve').terms[0].target, '弯曲')
  assert.notEqual(resolve(terms, historic, 'a curve').termConstraintSetId, resolve(terms, fresh, 'a curve').termConstraintSetId)
  assert.equal(resolve(terms, historic, 'a lens').termConstraintSetId, resolve(terms, fresh, 'a lens').termConstraintSetId)
  await terms.setProjectTerms({ projectId: first.id, expectedSelectionId: s.selectionId, libraryIds: [] })
  assert.equal(resolve(terms, terms.freezeProject({ projectId: first.id }), 'a lens').termConstraintSetId, 'none')
  assert.equal(resolve(terms, historic, 'a lens').terms[0].target, '透镜')
})

test('resolve checks scope and language before matching and reports applicable conflicts without silently choosing', async t => {
  const { records, terms } = await workspace(t)
  const project = await records.createProject('Two-source project')
  const specialized = await terms.saveLibrary({ name: 'Specific', entries: [
    book('H field', '该书磁场', { aliases: ['H'], caseSensitive: true }),
    book('coupler', '耦合器', { scope: { sourceId: 'book-A', sectionId: 'sec2' } }),
    book('mode', '模态', { scope: { domains: ['waves'] }, contextKeywords: ['excitation'] }),
    book('heading', '不采用的候选', { status: 'candidate' }),
  ] })
  const standard = await terms.saveLibrary({ name: 'Standard', entries: [
    general('H field', '磁场强度', { caseSensitive: true }),
    general('reflection', '反射'),
  ] })
  await terms.setProjectTerms({ projectId: project.id, libraryIds: [specialized.libraryId, standard.libraryId] })
  const frozen = terms.freezeProject({ projectId: project.id })

  const first = resolve(terms, frozen, 'H field and coupler', { sourceId: 'book-A', sectionId: 'sec2' })
  assert.deepEqual(first.terms.map(row => row.target), ['耦合器', '该书磁场'])
  assert.deepEqual(first.conflicts.map(row => [row.source, ...row.alternatives.map(x => x.target)]),
    [['H field', '该书磁场', '磁场强度']])
  const second = resolve(terms, frozen, 'H field and coupler', { sourceId: 'book-B', sectionId: 'sec2' })
  assert.deepEqual(second.terms.map(row => row.target), ['磁场强度'])
  assert.deepEqual(second.conflicts, [])
  assert.equal(resolve(terms, frozen, 'H field').terms[0].target, '磁场强度')
  assert.deepEqual(resolve(terms, frozen, 'TH xH h xcoupler heading reflections', { sourceId: 'book-A' }).terms, [])
  assert.deepEqual(resolve(terms, frozen, 'H field', { targetLanguage: 'ja' }).terms, [])
  assert.deepEqual(resolve(terms, frozen, 'mode excitation', { domains: ['waves'] }).terms.map(row => row.target), ['模态'])
  assert.deepEqual(resolve(terms, frozen, 'mode', { domains: ['waves'] }).terms, [])
  assert.deepEqual(resolve(terms, frozen, 'mode excitation', { domains: ['unrelated'] }).terms, [])
})

test('pure glossary builder imports evidenced candidates without a translation model or promoting scope', async t => {
  const { records, terms } = await workspace(t)
  const project = await records.createProject('Pure glossary')
  const { entries } = terms.buildCandidates({ sourceId: 'book-A', projectId: project.id, ...langs,
    text: 'source\ttarget\nProse without evidence.\nH field\t该书磁场\tDefined in this reference only.' })
  assert.deepEqual(entries, [{ source: 'H field', target: '该书磁场', ...langs, status: 'candidate',
    category: 'specialized', scope: { sourceId: 'book-A', projectId: project.id },
    evidence: { sourceId: 'book-A', line: 3, excerpt: 'H field\t该书磁场\tDefined in this reference only.' },
    definition: 'Defined in this reference only.' }])
  const library = await terms.saveLibrary({ name: 'Candidate glossary', entries })
  await terms.setProjectTerms({ projectId: project.id, libraryIds: [library.libraryId] })
  const frozen = terms.freezeProject({ projectId: project.id })
  assert.equal(resolve(terms, frozen, 'H field', { sourceId: 'book-A' }).termConstraintSetId, 'none')
  const reviewed = await terms.saveLibrary({ libraryId: library.libraryId, expectedRevisionId: library.revisionId,
    name: library.name, entries: [{ ...library.entries[0], status: 'confirmed' }] })
  assert.equal(reviewed.entries[0].id, library.entries[0].id)
  assert.deepEqual(resolve(terms, terms.freezeProject({ projectId: project.id }), 'H field', { sourceId: 'book-A' })
    .terms.map(row => row.target), ['该书磁场'])
  assert.equal(resolve(terms, terms.freezeProject({ projectId: project.id }), 'H field', { sourceId: 'book-B' })
    .termConstraintSetId, 'none')
  assert.equal(resolve(terms, frozen, 'H field', { sourceId: 'book-A' }).termConstraintSetId, 'none')
  assert.throws(() => terms.saveLibrary({ name: 'Bad scope', entries: [book('H field', '磁场', { scope: {} })] }),
    { code: 'INVALID_ARGUMENT' })
  assert.equal(terms.buildCandidates({ sourceId: 'book-A', ...langs, text: 'Just monolingual prose.' }).entries.length, 0)
})


test('real admitted translation freezes terms, keeps previous outputs, and never dispatches conflicts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-project-term-model-'))
  const store = join(dir, 'records.sqlite')
  const requests = []
  const firstRequest = Promise.withResolvers()
  const release = Promise.withResolvers()
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const { messages: [system, user] } = JSON.parse(text)
    const payload = JSON.parse(user.content)
    requests.push({ system: system.content, payload })
    if (requests.length === 1) { firstRequest.resolve(); await release.promise }
    const chosen = payload.terminology?.[0]?.target ?? '无固定术语'
    const events = [
      { choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }] },
      { choices: [{ delta: { content: chosen }, index: 0, finish_reason: null }] },
      { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }] },
    ]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n')
  })
  let mounted
  t.after(async () => {
    release.resolve()
    await mounted?.ctx.fiber.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const opts = { modelUrl: `http://127.0.0.1:${server.address().port}/v1` }
  mounted = await open(store, opts)
  const { records, terms, tasks, model } = mounted
  const project = await records.createProject('Experimental book')
  const doc = async sourceId => {
    const { taskId } = await tasks.importDocument({ content: Buffer.from('The H field is uniform.\n\nMeasure the H field now.'),
      format: 'txt' }, { projectId: project.id, sourceId, language: 'en', origin: 'manual' })
    const imported = await tasks.wait(taskId)
    assert.equal(imported.state, 'succeeded')
    return imported.docId
  }
  const docId = await doc('book-A')
  const otherDoc = await doc('book-B')
  const library = await terms.saveLibrary({ name: 'Book conventions', entries: [book('H field', '本书旧译', {
    evidence: { sourceId: 'book-A', excerpt: 'PRIVATE INTERNAL EVIDENCE' },
  })] })
  assert.equal(inspectRetentionDomain(store).version, 4)
  const linked = await terms.setProjectTerms({ projectId: project.id, libraryIds: [library.libraryId] })
  assert.equal(inspectRetentionDomain(store).version, 6)
  const frozen = terms.freezeProject({ projectId: project.id })
  const modelAdmission = model.freezeAdmission()
  await assert.rejects(tasks.submit(docId, { targetLang: langs.targetLanguage, mode: 'direct',
    expectedModelAdmission: { ...modelAdmission, timeoutMs: modelAdmission.timeoutMs + 1 } }),
  error => error.code === 'PRECONDITION_FAILED' && error.details.reason === 'model-admission-mismatch')
  assert.equal(requests.length, 0)
  const old = await tasks.submit(docId, { targetLang: langs.targetLanguage, mode: 'direct',
    expectedTermsSnapshot: frozen, expectedModelAdmission: modelAdmission })
  await Promise.race([firstRequest.promise, tasks.wait(old.taskId).then(finished => {
    throw Error(`Old run ended before first request: ${JSON.stringify(finished.error)}`)
  })])
  assert.equal(inspectRetentionDomain(store).version, 6)
  const revised = await terms.saveLibrary({ libraryId: library.libraryId, expectedRevisionId: library.revisionId,
    name: library.name, entries: [{ ...library.entries[0], target: '本书新译' }] })
  release.resolve()
  assert.equal((await tasks.wait(old.taskId)).state, 'succeeded')
  assert.equal(requests.length, 2)
  assert.ok(requests.every(({ payload }) => payload.terminology[0].target === '本书旧译'))
  assert.match(requests[0].system, /terminology/)
  assert.doesNotMatch(JSON.stringify(requests), /PRIVATE INTERNAL EVIDENCE/)
  assert.deepEqual(records.getTask(old.taskId).termsSnapshot, frozen)

  await mounted.ctx.fiber.dispose()
  mounted = await open(store, opts)
  assert.equal(mounted.records.getTask(old.taskId).termsSnapshot.libraries[0].revisionId, library.revisionId)
  const current = mounted.terms.freezeProject({ projectId: project.id })
  assert.equal(current.libraries[0].revisionId, revised.revisionId)
  const { prompts } = mounted
  const saved = await prompts.copyTemplate({ name: 'Book style' })
  const styleA = await prompts.updateTemplate({ id: saved.id, expectedVersion: saved.version, style: 'Style approved at workflow start.' })
  await prompts.bind({ ...TRANSLATION_FEATURE, configurationId: modelAdmission.configurationId, docId, templateId: styleA.id })
  const frozenPrompt = await mounted.model.resolvePromptSelection({ docId, pinned: modelAdmission })
  await prompts.updateTemplate({ id: styleA.id, expectedVersion: styleA.version, style: 'A later project edit changed the style.' })
  assert.notEqual((await mounted.model.resolvePromptSelection({ docId, pinned: modelAdmission })).prompt.contentId,
    frozenPrompt.prompt.contentId)
  const workflowAttempt = { runId: 'flow-run.example', stepId: 'translate', attemptId: 'flow-attempt.translation' }
  await assert.rejects(mounted.tasks.submit(otherDoc, { targetLang: langs.targetLanguage, mode: 'direct',
    expectedModelAdmission: modelAdmission, workflowAttempt, workflowTermsSnapshot: frozen,
    workflowPromptSelection: { docId, selection: frozenPrompt } }),
  error => error.code === 'PRECONDITION_FAILED' && error.details.reason === 'workflow-prompt-mismatch')
  const workflow = await mounted.tasks.submit(docId, { targetLang: langs.targetLanguage, mode: 'direct',
    expectedModelAdmission: modelAdmission, workflowAttempt, workflowTermsSnapshot: frozen,
    workflowPromptSelection: { docId, selection: frozenPrompt } })
  assert.equal((await mounted.tasks.wait(workflow.taskId)).state, 'succeeded')
  assert.deepEqual(mounted.records.getTask(workflow.taskId).promptSelection, frozenPrompt)
  assert.deepEqual(mounted.records.getTask(workflow.taskId).termsSnapshot, frozen)
  assert.ok(requests.slice(2, 4).every(({ payload }) => payload.terminology[0].target === '本书旧译' &&
    payload.effectiveTarget.stylePreference === styleA.style))
  await assert.rejects(mounted.records.updateTask(workflow.taskId, task => ({ ...task, promptSelection: undefined })),
    { code: 'INVALID_ARGUMENT' })
  await assert.rejects(mounted.tasks.submit(docId, { targetLang: langs.targetLanguage, mode: 'direct',
    expectedTermsSnapshot: frozen }), error => error.code === 'PRECONDITION_FAILED' && error.details.reason === 'terms-snapshot-mismatch')
  const fresh = await mounted.tasks.submit(docId, { targetLang: langs.targetLanguage, mode: 'direct',
    expectedTermsSnapshot: current })
  assert.equal((await mounted.tasks.wait(fresh.taskId)).state, 'succeeded')
  assert.ok(requests.slice(4, 6).every(({ payload }) => payload.terminology[0].target === '本书新译' &&
    payload.effectiveTarget.stylePreference === 'A later project edit changed the style.'))
  assert.ok(mounted.records.getDirectTranslation(docId, old.taskId).items.every(row => row.text === '本书旧译'))

  const other = await mounted.tasks.submit(otherDoc, { targetLang: langs.targetLanguage, mode: 'direct' })
  assert.equal((await mounted.tasks.wait(other.taskId)).state, 'succeeded')
  assert.ok(requests.slice(6, 8).every(({ payload, system }) => !payload.terminology && !system.includes('In terminology')))
  const conflict = await mounted.terms.saveLibrary({ name: 'Global convention', entries: [general('H field', '磁场强度')] })
  await mounted.terms.setProjectTerms({ projectId: project.id, expectedSelectionId: linked.selectionId,
    libraryIds: [library.libraryId, conflict.libraryId] })
  await assert.rejects(mounted.tasks.submit(docId, { targetLang: langs.targetLanguage, mode: 'direct' }),
    error => error.code === 'PRECONDITION_FAILED' && error.details.conflicts[0].alternatives.length === 2)
  assert.equal(requests.length, 8)
})
