import test from 'node:test'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/app.mjs'
import { runCli } from '../src/cli.mjs'
import { serve } from './fixtures/owner-http.mjs'
import { errorEnvelope } from '../src/protocol.mjs'
import { Service, z } from '../dist/dsh.mjs'
import { managePlugins } from '../src/plugin-install.mjs'
import { bootModelSettings, ensureProfile } from '../src/model-settings.mjs'
import BabelDOCSource from '../plugins/babeldoc/index.mjs'
import { Pdf } from '../src/adapters/pdf.mjs'

const pdf = Buffer.from('%PDF-FAKE-ORIGINAL\nA synthetic fixture.\n')
// One fixture-owned hook: Windows cannot remove an open SQLite store. Always
// attempt every close before removing files, retaining the first cleanup error.
async function closeFixture(apps, remove) {
  let failure
  for (const app of [...apps].reverse()) {
    try { await app.dispose() } catch (error) { failure ??= error }
  }
  try { await remove() } catch (error) { failure ??= error }
  if (failure) throw failure
}

async function fixture(t, tempRoot = tmpdir()) {
  // The host canonicalizes its store. Match that root before constructing
  // managed paths (macOS /var aliases and Windows short temp names included).
  const dir = await realpath(await mkdtemp(join(tempRoot, 'ivoraige-babeldoc-plugin-')))
  const apps = []
  t.after(() => closeFixture(apps, () => rm(dir, { recursive: true, force: true })))
  const engine = join(dir, 'engine.mjs')
  await writeFile(join(dir, 'pdf-email-cases.mjs'),
    await readFile(new URL('./fixtures/pdf-email-cases.mjs', import.meta.url)))
  await writeFile(engine, (await readFile(new URL('./fixtures/pdf-engine.mjs', import.meta.url), 'utf8'))
    .replace("adapterId: 'babeldoc', captureConfig", "adapterId: 'babeldoc', engineVersion: '0.7.1+ivoraige.3', captureConfig")
    .replace("? {} : { sourceLanguage: params.options.language }",
      "? { babeldoc: '0.7.1+ivoraige.3', layoutFitPolicy: 'fit-box-v1', underscoreLinePolicy: 'ascii-alnum-base-v1' } : { babeldoc: '0.7.1+ivoraige.3', layoutFitPolicy: 'fit-box-v1', underscoreLinePolicy: 'ascii-alnum-base-v1', sourceLanguage: params.options.language }"))
  const store = join(dir, 'db.sqlite')
  const config = { directory: join(dir, 'pdf'), command: process.execPath, args: [engine] }
  const open = async options => { const app = await createApp({ store, ...options }); apps.push(app); return app }
  return { dir, store, config, open }
}
async function importPdf(app) {
  const admitted = await app.operations.invoke('importDocument', { adapterId: 'babeldoc', format: 'pdf',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'babeldoc-independent' })
  const task = await app.tasks.wait(admitted.taskId)
  assert.equal(task.state, 'succeeded', JSON.stringify(task))
  return task.result.document
}

test('DSH owns BabelDOC across restart, disablement, missing files and removal despite legacy settings', async t => {
  const f = await fixture(t)
  const settingsDir = join(f.dir, 'settings')
  const components = { directory: join(f.dir, 'components') }
  const installedPdf = join(components.directory, 'legacy')
  await fs.mkdir(installedPdf, { recursive: true })
  await writeFile(join(installedPdf, 'unused.exe'), 'legacy test fixture')
  await writeFile(join(installedPdf, 'component.json'), JSON.stringify({
    id: 'babeldoc', version: '0.6.4', platform: process.platform, arch: process.arch,
    protocolVersion: 1, command: 'unused.exe', args: [], modelDirs: {},
  }))
  const { patchPath } = await ensureProfile(settingsDir)
  const old = { id: 'ivoraige-components', config: { installedPdf } }
  await writeFile(patchPath, JSON.stringify([old]))
  const options = { settingsDir, components }
  let app = await f.open(options)
  assert.equal(app.parse.adapters.get('babeldoc').version, '0.1.0')
  await app.dispose()

  const name = '@ivoraige/babeldoc-source'
  const manifest = JSON.parse(await readFile(join(settingsDir, 'package.json'), 'utf8'))
  const bundles = [...manifest.dsh.profile.bundles]
  const dir = join(settingsDir, 'node_modules', name)
  const change = (action, options) => managePlugins({ directory: settingsDir, storePath: f.store, name, action, ...options })
  await change('install', { packageDirectory: fileURLToPath(new URL('../plugins/babeldoc/', import.meta.url)),
    config: f.config })
  const developer = { ...options, pdf: { command: 'unused' } }
  app = await f.open(developer)
  const profile = app.ctx.get('profileContext')
  assert.equal(profile.installAnchor, fileURLToPath(new URL('../package.json', import.meta.url)))
  assert.deepEqual(profile.startedBundles, [...bundles, name])
  assert.equal(app.parse.adapters.get('babeldoc').version, '0.1.1')
  assert.equal(app.outputs.adapters.get('pdf').version, '0.1.1')
  const doc = await importPdf(app)
  const binding = app.records.record(doc.id).sourceBinding
  assert.equal(binding.deliveryId, undefined)
  await app.dispose()

  async function checkAbsent(config) {
    const app = await f.open(config)
    assert.ok(!app.parse.adapters.has('babeldoc') && !app.outputs.adapters.has('pdf'))
    assert.equal((await app.parse.parse({ format: 'txt', content: 'Still usable.' })).units[0].sourceText, 'Still usable.')
    assert.deepEqual(app.records.record(doc.id).sourceBinding, binding)
    assert.deepEqual(await readFile(binding.sourcePath), pdf)
    await app.dispose()
  }
  await change('disable')
  await checkAbsent(options)
  await change('enable')
  await fs.rm(dir, { recursive: true })
  await checkAbsent(developer)
  await change('remove')
  assert.deepEqual(JSON.parse(await readFile(patchPath, 'utf8')), [old])
  await checkAbsent(options)
  await checkAbsent(developer)
})

test('BabelDOC independent package imports, freezes, reopens and routes PDF/MD/JSON without models', async t => {
  const f = await fixture(t)
  let app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  assert.equal(JSON.parse(await readFile(new URL('../plugins/babeldoc/package.json', import.meta.url))).version, '0.1.1')
  assert.equal(app.parse.adapters.get('babeldoc').version, '0.1.1')
  assert.equal(app.outputs.adapters.get('pdf').version, '0.1.1')
  const doc = await importPdf(app)
  assert.equal(doc.sourceAdapterId, 'babeldoc')
  assert.equal(doc.sourceAdapterVersion, '0.1.1')
  const record = app.records.record(doc.id)
  assert.equal(record.sourceBinding.engineVersion, '0.7.1+ivoraige.3')
  assert.equal(record.sourceBinding.captureConfig.layoutFitPolicy, 'fit-box-v1')
  assert.equal(record.sourceBinding.captureConfig.underscoreLinePolicy, 'ascii-alnum-base-v1')
  for (const unit of app.records.listUnits(doc.id, { targetLang: 'zh' })) {
    const revision = await app.records.writeRevision(unit.id,
      { text: '中文 <b1> 结果。', targetLang: 'zh', baseRevisionId: null })
    await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
  }
  const output = await app.exporter.exportDocument(doc.id, { targetLang: 'zh', outputs: ['pdf', 'md', 'json'].map(format => ({ format })) })
  assert.equal(output.artifacts.length, 3)
  assert.ok(output.artifacts.every(item => item.snapshotId === output.snapshotId))
  assert.equal(output.artifacts.find(item => item.format === 'pdf').adapterId, 'pdf')
  const frozenBytes = await readFile(output.artifacts.find(item => item.format === 'pdf').path)
  assert.equal(app.records.listTasks().filter(task => task.kind === 'translate').length, 0)
  await app.dispose()
  app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  const replay = await app.exporter.exportDocument(doc.id, { targetLang: 'zh', snapshotId: output.snapshotId, outputs: [{ format: 'pdf' }] })
  assert.deepEqual(await readFile(replay.artifacts[0].path), frozenBytes)
  const source = await app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'pdf' }] })
  assert.deepEqual(await readFile(source.artifacts[0].path), pdf)
})

test('translated PDF replay pins the delivered package, adapter and schema while source access stays independent', async t => {
  const f = await fixture(t)
  const deliveryId = '1'.repeat(64)
  const install = { ...f.config, deliveryId }
  let app = await f.open()
  await app.ctx.plugin(BabelDOCSource, install)
  const doc = await importPdf(app)
  const binding = structuredClone(app.records.record(doc.id).sourceBinding)
  for (const unit of app.records.listUnits(doc.id, { targetLang: 'zh' })) {
    const revision = await app.records.writeRevision(unit.id,
      { text: '已有 <b1> 译文。', targetLang: 'zh', baseRevisionId: null })
    await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
  }
  const options = { targetLang: 'zh', outputs: [{ format: 'pdf' }] }
  const first = await app.exporter.exportDocument(doc.id, options)
  const bytes = await readFile(first.artifacts[0].path)
  const replay = { ...options, snapshotId: first.snapshotId }
  const check = app.outputs.adapters.get('pdf').validateExport
  const request = { contentMode: 'accepted-translation', targetLang: 'zh', provenance: doc, binding }
  assert.doesNotThrow(() => check(request))
  for (const changed of [{ sourceAdapterId: 'mineru' }, { sourceAdapterVersion: '0.1.0' },
    { bindingSchemaVersion: 2 }, { sourceAdapterVersion: undefined }]) {
    assert.throws(() => check({ ...request, provenance: { ...doc, ...changed } }), /adapter or binding version/)
  }
  for (const changed of [{ engineVersion: '0.7.1+ivoraige.2' },
    { captureConfig: { ...binding.captureConfig, babeldoc: '0.7.1+ivoraige.2' } }]) {
    assert.throws(() => check({ ...request, binding: { ...binding, ...changed } }), /requires 0\.7\.1\+ivoraige\.3/)
  }
  assert.throws(() => check({ ...request, binding: { ...binding, deliveryId: undefined } }), /original plugin/)
  assert.equal(app.parse.componentStatus().babeldoc.state, 'ready')
  assert.equal((await importPdf(app)).id, doc.id)
  await app.dispose()

  for (const [plugin, config] of [[BabelDOCSource, { deliveryId: '2'.repeat(64) }], [BabelDOCSource, {}], [Pdf, {}]]) {
    app = await f.open()
    await app.ctx.plugin(plugin, { ...f.config, storePath: f.store, ...config, command: 'unused' })
    await assert.rejects(app.exporter.exportDocument(doc.id, replay), { code: 'PRECONDITION_FAILED', message: /original .*plugin/ })
    const original = await app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'pdf' }] })
    assert.deepEqual(await readFile(original.artifacts[0].path), pdf)
    assert.deepEqual(app.records.record(doc.id).sourceBinding, binding)
    await app.dispose()
  }
  app = await f.open()
  await app.ctx.plugin(BabelDOCSource, install)
  const restored = await app.exporter.exportDocument(doc.id, replay)
  assert.deepEqual(await readFile(restored.artifacts[0].path), bytes)
  assert.equal(app.records.listTasks().filter(task => task.kind === 'translate').length, 0)
})

test('BabelDOC direct translation exports installed PDF replay only for the task’s supported target', async t => {
  const f = await fixture(t)
  const app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  const doc = await importPdf(app)
  let calls = 0
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    preflight() {}
    translate({ basis }) { calls++; return { text: '译文：' + basis.sourceText, modelId: 'fixture' } }
  }
  await app.ctx.plugin(Model)
  const run = async targetLang => {
    const { taskId } = await app.operations.invoke('translate', { docId: doc.id, mode: 'direct', targetLang })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    const result = await app.operations.invoke('listDirectTranslationUnits', { docId: doc.id, translationTaskId: taskId })
    return { taskId, result }
  }
  const chinese = await run('zh-CN')
  assert.deepEqual([...chinese.result.outputFormats].sort(), ['json', 'md', 'pdf'])
  assert.match(chinese.result.items[0].readableText, /E = mc²/)
  assert.doesNotMatch(chinese.result.items[0].readableText, /<b1>/)
  const request = ({ taskId }, targetLang, format) => app.operations.invoke('exportDocument', {
    docId: doc.id, contentMode: 'direct-translation', translationTaskId: taskId, targetLang, outputs: [{ format }],
  })
  const reflow = await request(chinese, 'zh-CN', 'pdf')
  const exported = await app.tasks.wait(reflow.taskId)
  assert.equal(exported.state, 'succeeded', exported.error?.message)
  assert.equal(exported.artifacts[0].translationTaskId, chinese.taskId)
  assert.match(await readFile(exported.artifacts[0].path, 'utf8'), /译文：/)
  const current = await app.operations.invoke('translate', { docId: doc.id,
    mode: 'careful', fillMissing: true, targetLang: 'zh-CN' })
  assert.equal((await app.tasks.wait(current.taskId)).state, 'succeeded')
  const page = await app.operations.invoke('listUnits', { docId: doc.id, view: 'current', targetLang: 'zh-CN' })
  assert.deepEqual([...page.outputFormats].sort(), ['json', 'md', 'pdf'])
  assert.match(page.items[0].readableText, /E = mc²/)
  assert.match(page.items[0].text, /<b1>/)
  const draftOutput = await app.exporter.exportDocument(doc.id, {
    contentMode: 'current-translation', targetLang: 'zh-CN', outputs: [{ format: 'pdf' }],
  })
  assert.match(await readFile(draftOutput.artifacts[0].path, 'utf8'), /译文：/)
  assert.ok(app.records.listUnits(doc.id, { targetLang: 'zh-CN' }).every(unit => !unit.acceptedRevisionId))
  const french = await run('fr')
  assert.deepEqual([...french.result.outputFormats].sort(), ['json', 'md'])
  await assert.rejects(request(french, 'fr', 'pdf'), { code: 'PRECONDITION_FAILED', message: /Translated PDF replay supports only/ })
  const text = await request(french, 'fr', 'md')
  assert.equal((await app.tasks.wait(text.taskId)).state, 'succeeded')
  assert.equal(calls, doc.translatableCount * 3)
})

test('BabelDOC source absence and missing runtime leave stored records and TXT usable', async t => {
  const f = await fixture(t)
  let app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  const doc = await importPdf(app)
  await app.dispose()
  app = await f.open()
  assert.equal(app.records.getDocument(doc.id).sourceAdapterId, 'babeldoc')
  await assert.rejects(app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'pdf' }] }), { code: 'INVALID_ARGUMENT' })
  await app.ctx.plugin(BabelDOCSource, { ...f.config, command: '/missing/babeldoc/python' })
  const admitted = await app.operations.invoke('importDocument', { adapterId: 'babeldoc', format: 'pdf',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'missing' })
  assert.equal((await app.tasks.wait(admitted.taskId)).state, 'failed')
  const source = await app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'pdf' }] })
  assert.deepEqual(await readFile(source.artifacts[0].path), pdf)
  const txt = (await app.records.importDocument({ format: 'txt', content: 'Still usable.' }, { language: 'en', sourceId: 'text' })).document
  assert.ok((await app.exporter.exportDocument(txt.id, { contentMode: 'source', outputs: [{ format: 'json' }] })).artifacts.length)
})

test('independent BabelDOC errors retain HTTP status, CLI exit and actionable task message', async t => {
  const f = await fixture(t), app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  const unregister = app.operationCatalog.register({ id: 'probeBabeldocError', inputSchema: z.object({}).strict(),
    resultSchema: z.object({}).strict(), handler: () => app.parse.parse({ adapterId: 'babeldoc', format: 'pdf',
      content: Buffer.from('not a PDF') }) })
  t.after(unregister)
  const server = await serve(app, { port: 0 })
  t.after(() => server.close())
  const response = await fetch(`${server.url}/api/operations/probeBabeldocError`, { method: 'POST', body: '{}' })
  const body = await response.json()
  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'INVALID_ARGUMENT')
  assert.equal(body.error.message, 'Input is not a PDF file')
  let stdout = '', stderr = ''
  const exit = await runCli(['--json', 'call', 'probeBabeldocError', '--set', '{}'],
    { app, stdout: { write: chunk => { stdout += chunk } }, stderr: { write: chunk => { stderr += chunk } } })
  assert.equal(exit, 2)
  assert.deepEqual(JSON.parse(stdout), body)
  assert.match(stderr, /Input is not a PDF file/)
  const admitted = await app.operations.invoke('importDocument', { adapterId: 'babeldoc', format: 'pdf',
    contentBase64: Buffer.from('not a PDF').toString('base64'), language: 'en', sourceId: 'bad-babeldoc' })
  const task = await app.tasks.wait(admitted.taskId)
  assert.equal(task.state, 'failed')
  assert.equal(task.error?.message, 'Input is not a PDF file')
  assert.throws(() => app.outputs.get('pdf', { adapterId: 'pdf', contentMode: 'accepted-translation',
    targetLang: 'zh', provenance: { language: 'en' }, binding: { adapterId: 'babeldoc' } }), error => {
    const mapped = errorEnvelope(error)
    assert.equal(mapped.status, 412)
    assert.equal(mapped.body.error.code, 'PRECONDITION_FAILED')
    assert.match(mapped.body.error.message, /reimport with the matching runtime/)
    return true
  })
})

test('BabelDOC package has no private host imports and rejects store spoofing', async t => {
  const f = await fixture(t)
  const app = await f.open()
  await assert.rejects(async () => await app.ctx.plugin(BabelDOCSource, { ...f.config, storePath: join(f.dir, 'other.sqlite') }), { code: 'INVALID_ARGUMENT' })
  await assert.rejects(async () => await app.ctx.plugin(BabelDOCSource, { ...f.config, deliveryId: 'A'.repeat(64) }), { code: 'INVALID_ARGUMENT' })
  for (const name of ['index.mjs', 'pdf-text.mjs', 'errors.mjs']) {
    const source = await readFile(new URL(`../plugins/babeldoc/${name}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /from ['"]\.\.\//)
    assert.doesNotMatch(source, /import .*cordis|import .*dsh|translationModel/)
  }
})

test('BabelDOC old and new mounts conflict explicitly and release registrations on close', async t => {
  const f = await fixture(t)
  let app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  await assert.rejects(async () => await app.ctx.plugin(Pdf, { ...f.config, storePath: f.store }), /already registered|duplicate/i)
  await app.dispose()
  app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  await importPdf(app)
})

for (const oldVersion of ['0.7.1+ivoraige.2', '0.7.1+ivoraige.1', '0.7.1', '0.6.4']) test(`BabelDOC runtime ${oldVersion} output is rejected rather than relabeled compatible`, async t => {
  const f = await fixture(t)
  const engine = f.config.args[0]
  await writeFile(engine, (await readFile(engine, 'utf8')).replaceAll('0.7.1+ivoraige.3', oldVersion))
  const app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  const admitted = await app.operations.invoke('importDocument', { adapterId: 'babeldoc', format: 'pdf',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'old' })
  assert.equal((await app.tasks.wait(admitted.taskId)).state, 'failed')
  assert.equal(app.parse.componentStatus().babeldoc.state, 'unavailable')
  assert.ok(app.parse.listAdapters().includes('txt'))
  assert.equal(app.records.listDocuments().length, 0)
})

test('BabelDOC frozen output rejects old/cross-engine bindings without requesting a model or sidecar', async t => {
  const f = await fixture(t)
  const registrations = new Map(), disposers = []
  let requests = 0, closed = 0
  const services = {
    'ivoraige.storePath': f.store,
    'ivoraige.sidecarFactory': { create: () => ({ request: () => { requests++; throw Error('unexpected request') }, close: () => { closed++ } }) },
    'ivoraige.parse': { register: value => { registrations.set('source', value); return () => {} } },
    'ivoraige.outputs': { register: value => { registrations.set('output', value); return () => {} } },
  }
  BabelDOCSource({ get: name => { assert.ok(name in services, `Unexpected host capability: ${name}`); return services[name] },
    effect: fn => disposers.push(fn()) }, f.config)
  const output = registrations.get('output')
  assert.equal(output.supports({ adapterId: 'mineru' }, 'source'), false)
  const frozen = { document: { language: 'en' }, snapshot: { targetLang: 'zh' }, units: [],
    sourceBinding: { adapterId: 'babeldoc', captureConfig: {}, engineVersion: '0.6.4' } }
  await assert.rejects(output.rebuild(frozen), /requires 0.7.1/)
  await assert.rejects(output.rebuild({ ...frozen, snapshot: { contentMode: 'source' },
    sourceBinding: { adapterId: 'mineru' } }), /another engine/)
  assert.equal(requests, 0)
  for (const dispose of disposers.reverse()) if (dispose) await dispose()
  assert.equal(closed, 1)
})

test('BabelDOC independent mount cleans up missing-assets, crash and timeout failures', async t => {
  for (const [mode, code] of [['missing-assets', 'COMPONENT_MISSING'], ['crash-always', 'UPSTREAM_FAILURE'], ['hang', 'UPSTREAM_FAILURE']]) {
    await t.test(mode, async t => {
      const f = await fixture(t)
      const app = await f.open()
      const engine = fileURLToPath(new URL('./fixtures/pdf-sidecar.mjs', import.meta.url))
      await app.ctx.plugin(BabelDOCSource, { ...f.config, args: [engine, mode], timeoutMs: mode === 'hang' ? 1000 : 10000 })
      const source = app.ctx.get('ivoraige.parse').adapters.get('babeldoc')
      await assert.rejects(source.parse({ content: pdf, language: 'en' }), { code })
      assert.deepEqual(await readdir(join(f.config.directory, 'work')), [])
      assert.equal(app.records.listDocuments().length, 0)
      const txt = (await app.records.importDocument({ format: 'txt', content: 'Faults stay local.' },
        { sourceId: `failure-${mode}`, language: 'en' })).document
      assert.ok((await app.exporter.exportDocument(txt.id, { contentMode: 'source', outputs: [{ format: 'md' }] })).artifacts.length)
      await app.dispose()
    })
  }
})

test('BabelDOC independent capture cancels and closes without leaving documents or working files', async t => {
  const f = await fixture(t)
  const entered = join(f.dir, 'parse-entered')
  let app = await f.open()
  await app.ctx.plugin(BabelDOCSource, { ...f.config, args: [...f.config.args, 'hang-parse', entered], timeoutMs: 10000 })
  const admitted = await app.operations.invoke('importDocument', { adapterId: 'babeldoc', format: 'pdf',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'cancel' })
  const deadline = Date.now() + 5000
  while ((await readFile(entered, 'utf8').catch(() => '')) !== 'entered') {
    assert.ok(Date.now() < deadline, 'Capture did not start')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await app.tasks.cancel(admitted.taskId)
  assert.equal((await app.tasks.wait(admitted.taskId)).state, 'canceled')
  assert.deepEqual(await readdir(join(f.config.directory, 'work')), [])
  assert.equal(app.records.listDocuments().length, 0)
  await app.dispose()
  app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  await importPdf(app)
})

test('legacy-first BabelDOC mount rejects the independent package without replacing the source', async t => {
  const f = await fixture(t)
  let app = await f.open()
  await app.ctx.plugin(Pdf, { ...f.config, storePath: f.store })
  const original = app.ctx.get('ivoraige.parse').adapters.get('babeldoc')
  await assert.rejects(async () => await app.ctx.plugin(BabelDOCSource, f.config), /already registered/)
  assert.equal(app.ctx.get('ivoraige.parse').adapters.get('babeldoc'), original)
  await importPdf(app)
  await app.dispose()
  app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  await importPdf(app)
})

test('BabelDOC legacy mount works through a temporary-root directory alias', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-babeldoc-temp-alias-'))
  const target = join(root, 'target'), alias = join(root, 'alias')
  await fs.mkdir(target)
  await symlink(target, alias, 'junction')
  const f = await fixture(t, alias)
  // Register after the fixture so SQLite and child processes are closed first.
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(f.dir, await realpath(f.dir))
  const app = await f.open()
  await app.ctx.plugin(Pdf, { ...f.config, storePath: f.store })
  await importPdf(app)
})

test('BabelDOC fixture closes all hosts before removal when a test assertion fails early', async () => {
  const order = []
  const apps = [1, 2].map(id => ({ dispose: async () => { order.push(`close-${id}`) } }))
  const assertion = new Error('early test assertion')
  await assert.rejects(async () => {
    try { throw assertion }
    finally {
      await closeFixture(apps, async () => {
        assert.deepEqual(order, ['close-2', 'close-1'])
        order.push('remove')
      })
    }
  }, error => error === assertion)
  assert.deepEqual(order, ['close-2', 'close-1', 'remove'])
})

test('BabelDOC fixture continues cleanup after close errors and preserves the first error', async () => {
  const order = [], first = new Error('first close failure')
  const apps = [
    { dispose: async () => { order.push('close-1'); throw new Error('later close failure') } },
    { dispose: async () => { order.push('close-2'); throw first } },
  ]
  await assert.rejects(closeFixture(apps, async () => {
    order.push('remove')
    throw new Error('later removal failure')
  }), error => error === first)
  assert.deepEqual(order, ['close-2', 'close-1', 'remove'])
})


async function filesystemFaults(overrides, operation) {
  const originals = Object.fromEntries(Object.keys(overrides).map(name => [name, fs[name]]))
  Object.assign(fs, overrides)
  syncBuiltinESMExports()
  try { return await operation() }
  finally { Object.assign(fs, originals); syncBuiltinESMExports() }
}

for (const scenario of ['parse', 'import', 'rebuild', 'publish-new', 'publish-repair', 'cleanup-only']) {
  test(`BabelDOC ${scenario} retains primary failures when filesystem cleanup fails`, async t => {
    const f = await fixture(t), app = await f.open()
    const primary = Object.assign(new Error('primary operation failure'), { code: 'CONFLICT', details: { canceled: true } })
    const busy = Object.assign(new Error('simulated locked file'), { code: 'EBUSY' })
    const denied = Object.assign(new Error('simulated cleanup EPERM'), { code: 'EPERM' })
    const originalRm = fs.rm, originalCopy = fs.copyFile, originalRename = fs.rename
    const config = scenario === 'parse' ? { ...f.config, args: [...f.config.args, 'fail-parse'] } : f.config
    await app.ctx.plugin(BabelDOCSource, config)
    const source = app.ctx.get('ivoraige.parse').adapters.get('babeldoc')
    const output = app.ctx.get('ivoraige.outputs').adapters.get('pdf')
    const input = { content: pdf, language: 'en' }
    let binding
    if (scenario === 'rebuild' || scenario === 'publish-repair') {
      binding = (await source.parse(input)).sourceBinding
      if (scenario === 'publish-repair') await writeFile(binding.sourcePath, 'damaged saved source')
    }
    let cleanupCalls = 0
    const faults = { rm: async (path, ...args) => {
      if (String(path).startsWith(f.config.directory)) { cleanupCalls++; throw denied }
      return originalRm(path, ...args)
    } }
    if (scenario === 'publish-new') faults.copyFile = async (from, to, ...args) => {
      await originalCopy(from, to, ...args)
      if (String(to).includes('sources')) await writeFile(to, 'damaged during publication')
    }
    if (scenario === 'publish-repair') faults.rename = async (from, to, ...args) => {
      if (String(from).endsWith('.repair')) throw busy
      return originalRename(from, to, ...args)
    }
    if (scenario === 'rebuild') {
      // A valid source reaches the real rebuild path; writing its snapshot then
      // encounters the locked-file primary error before finally removes work.
      const originalWrite = fs.writeFile
      faults.writeFile = async (path, ...args) => {
        if (String(path).endsWith('snapshot.json')) throw busy
        return originalWrite(path, ...args)
      }
    }
    await filesystemFaults(faults, async () => {
      const operation = scenario === 'import'
        ? source.import(input, async () => { throw primary }, () => false)
        : scenario === 'rebuild'
          ? output.rebuild({ sourceBinding: binding, snapshot: { targetLang: 'zh' }, document: { language: 'en' }, units: [] })
          : source.parse(input)
      await assert.rejects(operation, error => {
        if (scenario === 'import') {
          assert.equal(error, primary)
          assert.equal(error.details.canceled, true)
        } else if (scenario === 'rebuild' || scenario === 'publish-repair') assert.equal(error, busy)
        else if (scenario === 'parse') {
          assert.equal(error.code, 'UPSTREAM_FAILURE')
          assert.match(error.message, /fixture parse failure/)
        } else if (scenario === 'publish-new') assert.equal(error.code, 'PRECONDITION_FAILED')
        else assert.equal(error, denied, 'Cleanup-only failure must not be hidden')
        if (scenario !== 'cleanup-only') {
          assert.ok(error.cleanupErrors.includes(denied))
          assert.equal(Object.keys(error).includes('cleanupErrors'), false)
        }
        return true
      })
    })
    assert.ok(cleanupCalls >= 1)
  })
}

test('BabelDOC keeps the pinned exact source-language binding contract', async t => {
  const f = await fixture(t), app = await f.open()
  await app.ctx.plugin(BabelDOCSource, f.config)
  const output = app.ctx.get('ivoraige.outputs').adapters.get('pdf')
  for (const language of ['en', 'zh', 'zh-CN', 'zh-Hans']) {
    const captureConfig = { babeldoc: '0.7.1+ivoraige.3', layoutFitPolicy: 'fit-box-v1', underscoreLinePolicy: 'ascii-alnum-base-v1',
      ...(language === 'en' ? {} : { sourceLanguage: language }) }
    const request = { provenance: { language }, targetLang: language === 'en' ? 'zh' : 'en', binding: { engineVersion: '0.7.1+ivoraige.3', captureConfig } }
    assert.doesNotThrow(() => output.validateExport(request))
    const changed = { sourceLanguage: language === 'en' ? 'en' : language === 'zh' ? 'zh-CN' : 'zh' }
    assert.throws(() => output.validateExport({ ...request, binding: { ...request.binding, captureConfig: { ...captureConfig, ...changed } } }), /source language differs/)
  }
})


test('only a development mount honors an explicit PDF directory in a shared profile', async t => {
  const f = await fixture(t)
  const configured = join(f.dir, 'custom')
  for (const managed of [false, true]) {
    const host = await bootModelSettings({ directory: join(f.dir, 'settings'), storePath: f.store })
    try {
      await host.ctx.plugin(BabelDOCSource, { ...f.config, directory: configured,
        ...(managed && { deliveryId: 'a'.repeat(64) }) })
      const { sourceBinding } = await host.ctx.get('ivoraige.parse').parse({ format: 'pdf', content: pdf, language: 'en' })
      const root = managed ? f.config.directory : configured
      assert.equal(dirname(sourceBinding.sourcePath), join(root, 'sources'))
      assert.deepEqual(await readFile(sourceBinding.sourcePath), pdf)
    } finally { await host.dispose() }
  }
})

test('BabelDOC canonicalizes ancestor aliases but rejects a symlink managed root', async t => {
  const f = await fixture(t), app = await f.open()
  const alias = join(f.dir, 'alias')
  await symlink(f.dir, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(async () => await app.ctx.plugin(BabelDOCSource,
    { ...f.config, directory: alias }), /directory must not be a symlink/)
  await app.ctx.plugin(BabelDOCSource, { ...f.config, directory: join(alias, 'pdf'), storePath: join(alias, 'db.sqlite') })
  const doc = await importPdf(app)
  const binding = app.records.record(doc.id).sourceBinding
  assert.equal(binding.sourcePath, await realpath(binding.sourcePath))
  const source = await app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'pdf' }] })
  assert.deepEqual(await readFile(source.artifacts[0].path), pdf)
})

for (const committed of [false, true]) {
  test(`BabelDOC reference lookup failure preserves persistence error and source (committed=${committed})`, async t => {
    const f = await fixture(t), app = await f.open()
    await app.ctx.plugin(BabelDOCSource, f.config)
    const records = app.records
    const insert = records.insertDocument.bind(records)
    const referenced = records.referencesSourcePath.bind(records)
    const primary = Object.assign(new Error('original persistence failure'), { code: 'UPSTREAM_FAILURE' })
    const lookup = Object.assign(new Error('reference lookup unavailable'), { code: 'SQLITE_IOERR' })
    let checks = 0
    records.insertDocument = async (...args) => {
      if (committed) await insert(...args)
      throw primary
    }
    // This is the synchronous callback wired by the production Importer.
    // Storage/readiness failures can throw; there is no asynchronous callback.
    records.referencesSourcePath = () => { checks++; throw lookup }
    try {
      await assert.rejects(records.importDocument({ format: 'pdf', content: pdf },
        { sourceId: 'reference-read-failure', language: 'en' }), error => {
        assert.equal(error, primary)
        assert.ok(error.cleanupErrors.includes(lookup))
        return true
      })
    } finally {
      records.insertDocument = insert
      records.referencesSourcePath = referenced
    }
    assert.equal(checks, 1)
    const sources = await readdir(join(f.config.directory, 'sources'))
    assert.equal(sources.length, 1, 'Unknown references must not delete a potentially committed source')
    assert.deepEqual(await readFile(join(f.config.directory, 'sources', sources[0])), pdf)
    assert.deepEqual(await readdir(join(f.config.directory, 'work')), [])
    assert.equal(records.listDocuments().length, committed ? 1 : 0)
    if (committed) {
      const doc = records.listDocuments()[0]
      const result = await app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'pdf' }] })
      assert.deepEqual(await readFile(result.artifacts[0].path), pdf)
    }
  })
}

for (const version of ['0.7.1+ivoraige.2', '0.7.1+ivoraige.1', '0.6.4']) {
  test(`BabelDOC ${version} bindings retain originals and frozen readable exports without relabeling`, async t => {
    const f = await fixture(t)
    const engine = f.config.args[0]
    const modern = await readFile(engine, 'utf8')
    await writeFile(engine, modern.replaceAll('0.7.1+ivoraige.3', version)
      .replaceAll(", layoutFitPolicy: 'fit-box-v1'", '')
      .replaceAll(version === '0.7.1+ivoraige.2' ? '__keep__' : ", underscoreLinePolicy: 'ascii-alnum-base-v1'", ''))
    let app = await f.open()
    await app.ctx.plugin(Pdf, { ...f.config, storePath: f.store })
    assert.equal(app.parse.adapters.get('babeldoc').version, '0.1.0')
    const doc = await importPdf(app)
    const binding = structuredClone(app.records.record(doc.id).sourceBinding)
    assert.equal(binding.engineVersion, version)
    for (const unit of app.records.listUnits(doc.id, { targetLang: 'zh' })) {
      const revision = await app.records.writeRevision(unit.id,
        { targetLang: 'zh', text: '历史中文 <b1> 结果。', baseRevisionId: null })
      await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
    }
    const frozen = await app.exporter.exportDocument(doc.id,
      { targetLang: 'zh', outputs: [{ format: 'md' }, { format: 'json' }] })
    const content = new Map(await Promise.all(frozen.artifacts.map(async item => [item.format, await readFile(item.path)])))
    await app.dispose()
    await writeFile(engine, modern)
    app = await f.open()
    await app.ctx.plugin(Pdf, { ...f.config, storePath: f.store })
    const compatible = await app.exporter.exportDocument(doc.id,
      { targetLang: 'zh', snapshotId: frozen.snapshotId, outputs: [{ format: 'md' }, { format: 'json' }] })
    for (const item of compatible.artifacts) assert.deepEqual(await readFile(item.path), content.get(item.format))
    await app.dispose()
    app = await f.open()
    // A missing executable proves readable/original export and old-binding
    // refusal do not silently invoke a replacement renderer or reparse.
    await app.ctx.plugin(BabelDOCSource, { ...f.config, command: '/missing/babeldoc/python' })
    await assert.rejects(app.exporter.exportDocument(doc.id,
      { targetLang: 'zh', snapshotId: frozen.snapshotId, outputs: [{ format: 'md' }, { format: 'json' }] }),
    { code: 'PRECONDITION_FAILED' })
    const original = await app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'pdf' }] })
    assert.deepEqual(await readFile(original.artifacts[0].path), pdf)
    await assert.rejects(app.exporter.exportDocument(doc.id,
      { targetLang: 'zh', snapshotId: frozen.snapshotId, outputs: [{ format: 'pdf' }] }), /requires 0\.7\.1\+ivoraige\.3/)
    assert.deepEqual(app.records.record(doc.id).sourceBinding, binding)
    assert.equal(app.records.listTasks().filter(task => task.kind === 'translate').length, 0)
    await app.dispose()
    app = await f.open()
    await app.ctx.plugin(BabelDOCSource, f.config)
    const reimported = await importPdf(app) // Explicitly reimport the same sourceId.
    assert.notEqual(reimported.id, doc.id)
    assert.equal(app.records.record(reimported.id).sourceBinding.engineVersion, '0.7.1+ivoraige.3')
    assert.ok(app.records.listUnits(reimported.id, { targetLang: 'zh' }).every(unit => !unit.acceptedRevisionId))
    assert.deepEqual(app.records.record(doc.id).sourceBinding, binding)
    assert.equal(app.records.listDocuments().length, 2)
  })
}

for (const [key, expected] of [['layoutFitPolicy', 'fit-box-v1'], ['underscoreLinePolicy', 'ascii-alnum-base-v1']]) {
  for (const policy of ['wrong-policy', undefined]) {
    test(`BabelDOC refuses new capture and translated replay with ${key}=${policy}`, async t => {
      const f = await fixture(t), app = await f.open()
      const engine = f.config.args[0]
      await writeFile(engine, (await readFile(engine, 'utf8')).replaceAll(
        `${key}: '${expected}'`, `${key}: ${JSON.stringify(policy)}`))
      await app.ctx.plugin(BabelDOCSource, f.config)
      const source = app.ctx.get('ivoraige.parse').adapters.get('babeldoc')
      const output = app.ctx.get('ivoraige.outputs').adapters.get('pdf')
      await assert.rejects(source.parse({ content: pdf, language: 'en' }), /invalid source bindings/)
      assert.equal(source.status().state, 'unavailable')
      assert.equal(app.records.listDocuments().length, 0)
      await assert.rejects(output.rebuild({ document: { language: 'en' }, snapshot: { targetLang: 'zh' }, units: [],
        sourceBinding: { adapterId: 'babeldoc', engineVersion: '0.7.1+ivoraige.3',
          captureConfig: { babeldoc: '0.7.1+ivoraige.3', layoutFitPolicy: 'fit-box-v1', underscoreLinePolicy: 'ascii-alnum-base-v1', [key]: policy } } }), new RegExp(expected))
    })
  }
}

test('BabelDOC independent source renders escaped Markdown with headings, literal syntax and links', async t => {
  const f = await fixture(t), app = await f.open()
  await app.ctx.plugin(BabelDOCSource, { ...f.config, args: [...f.config.args, 'markdown-structure'] })
  const doc = await importPdf(app)
  const sourceOut = await app.exporter.exportDocument(doc.id, { contentMode: 'source', outputs: [{ format: 'md' }] })
  const sourceMd = await readFile(sourceOut.artifacts[0].path, 'utf8')
  assert.match(sourceMd, /^<!-- ivoraige snapshot:\S+ revisions:\S+ -->\n\n# PDF document\n\n/m)
  assert.match(sourceMd, /\n## Results\\_2026 a&lt;b\n\n/)
  assert.match(sourceMd, /\n1&#46; Metric\\_Total = x\\\\alpha &amp; 5 &lt; 7; &lt;b2&gt; &amp;lt; 1\.\n\n/)
  assert.match(sourceMd, /\nFigure\\_1: \\\*literal\\\* caption\.\n\n/)
  assert.match(sourceMd, /\nα\\_x\\_1 &lt; y end\n$/)
  for (const unit of app.records.listUnits(doc.id, { targetLang: 'zh' }).filter(item => item.translatable)) {
    const text = unit.order === 0
      ? '1. 方法与 <b1> *字面量*'
      : '行一 <b2>\n===\n    缩进与 _x_1_ https://example.com/a_b author_1@example.com'
    const revision = await app.records.writeRevision(unit.id, { text, targetLang: 'zh', baseRevisionId: null })
    await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
  }
  const zhOut = await app.exporter.exportDocument(doc.id, { targetLang: 'zh', outputs: [{ format: 'md' }] })
  const zhMd = await readFile(zhOut.artifacts[0].path, 'utf8')
  assert.match(zhMd, /\n## 1&#46; 方法与 a&lt;b \\\*字面量\\\*\n\n/)
  assert.match(zhMd, /\n\\===\n&#32;&#32;&#32;&#32;缩进与 \\_x\\_1\\_ \[https:\/\/example\.com\/a\\_b\]\(<https:\/\/example\.com\/a_b>\)&#32;\[author\\_1&#64;example\.com\]\(<mailto:author_1@example\.com>\)\n\n/)
})
