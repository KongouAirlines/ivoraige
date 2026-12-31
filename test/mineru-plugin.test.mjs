import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createApp } from '../src/app.mjs'
import { AppBoot, Service } from '../dist/dsh.mjs'
import { MinerUSource, projectStructured, verifyMineruBundle } from '../plugins/mineru/index.mjs'

const pdf = Buffer.from('%PDF-1.4\n%%EOF\n')
const fixtures = new WeakMap()

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ivoraige-mineru-'))
  const state = { apps: [], cleanups: [] }
  fixtures.set(t, state)
  t.after(async () => {
    // Node runs after hooks in registration order and stops after a thrown
    // hook. On Windows an open SQLite file prevents removing the directory.
    let failure
    const close = async fn => { try { await fn() } catch (error) { failure ??= error } }
    for (const cleanup of state.cleanups.reverse()) await close(cleanup)
    for (const app of state.apps.reverse()) await close(() => app.dispose())
    if (failure) throw failure
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

async function createFixtureApp(t, options) {
  const app = await createApp(options)
  fixtures.get(t).apps.push(app)
  return app
}

async function fakeRunner(dir, { nested = false, producerVersion = '4.0.10', rich } = {}) {
  const path = join(dir, 'fake-runner.mjs')
  await writeFile(path, `import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
const documents = ${JSON.stringify(rich ?? null)};
for await (const line of createInterface({input:process.stdin})) {
const request = JSON.parse(line);
const send = result => process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');
if (request.method === 'handshake') {send({protocolVersion:1,capabilities:{parse:['pdf'],rebuild:['pdf']}});continue;}
if (request.method === 'configure') {send({});continue;}
if (request.method === 'shutdown') {send(null);break;}
if (request.method === 'inspectPage') {
 const {page,region}=request.params;
 send({png:page===2?'bad-data':'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
   width:1,height:1,...(region ? {text:'42'} : {}),privatePath:request.params.path});
 continue;
}
if (request.method === 'rebuild') {
 const output=Buffer.from('%PDF-1.4\\n'+request.params.replacements.map(row=>row.text).join('|')+'\\n%%EOF\\n');
 await writeFile(request.params.outputPath,output,{flag:'wx'});
 send({sha256:createHash('sha256').update(output).digest('hex'),size:output.length,
  ...(request.params.projectionVersion===3 ? {warnings:['pdf_layout_scaled'],warningPages:{pdf_layout_scaled:[1,0]}} : {})});
 continue;
}
const output = request.params.options.outputDir;
const rich = Array.isArray(documents) ? documents.shift() : documents;
await mkdir(join(output, 'images'), {recursive:true});
await writeFile(join(output, 'images', 'page_0_image_1.png'), Buffer.from([1,2,3]));
const blocks = [{type:'doc_title',index:0,content:[{type:'text',content:'A'}]},{type:'image',index:1,content:[]},{type:'text',index:2,content:[{type:'text',content:'B'}]}${nested ? ",{type:'chart',index:3,content:[{type:'chart_caption',index:4,content:[{type:'text',content:'Chart caption'}]},{type:'chart_body',index:5,content:'<table><tr><td>A</td></tr></table>'},{type:'chart_footnote',index:6,content:[{type:'text',content:'Chart source'}]}]}" : ''}].map((block,i)=>({...block,bbox:[1,2,3+i,4+i]}));
const pages = rich?.pages ?? [{page_idx:0,blocks}];
await writeFile(join(output, 'middle_json.json'), JSON.stringify({schema:'docvortex.middle',schema_version:'2.0',pages,metadata:{producer:{name:'mineru',version:${JSON.stringify(producerVersion)}}}}));
const views = blocks.map((block,i)=>({type:block.type,bbox:block.bbox,content:i===0?'A':i===1?{image_path:'images/page_0_image_1.png'}:i===2?'B':'Table body',...(i===3?{captions:[{content:'Chart caption'}],footnotes:[{content:'Chart source'}]}:{})}));
await writeFile(join(output, 'structured_content.json'), JSON.stringify({pages:rich?.views ?? [{page_idx:0,blocks:views}]}));
await writeFile(join(output, 'markdown.md'), '# A\\n\\nB\\n');
if (rich) await writeFile(join(output,'projection.json'),JSON.stringify(rich.projection));
send({doc:{engineVersion:'4.0.10',schema:'docvortex.middle',schemaVersion:'2.0',
 ...(rich ? {projectionVersion:rich.projection.version,pagePlan:rich.plan ?? rich.projection.pagePlan} : {})}});
}
`)
  return path
}

test('MinerU source imports complete saved bundle and exports source MD/JSON without translation', async t => {
  const dir = await fixture(t)
  const runner = await fakeRunner(dir)
  const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), storePath: join(dir, 'db.sqlite'),
    command: process.execPath, runner })
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'synthetic' })
  const completed = await app.tasks.wait(admitted.taskId)
  assert.equal(completed.state, 'succeeded', JSON.stringify(completed))
  const document = app.records.listDocuments()[0]
  assert.equal(document.sourceAdapterId, 'mineru')
  assert.equal(document.translatableCount, 2)
  assert.equal(app.records.listUnits(document.id, { targetLang: 'zh' }).length, 3)
  const record = app.records.record(document.id)
  assert.equal(record.sourceIR.resources.length, 1)
  assert.equal(record.sourceBinding.engineVersion, '4.0.10')
  assert.equal(await verifyMineruBundle(record.sourceBinding,
    { directory: join(dir, 'mineru-data'), storePath: join(dir, 'db.sqlite') }), true)
  const repeated = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'synthetic' })
  assert.equal((await app.tasks.wait(repeated.taskId)).state, 'succeeded')
  assert.equal(await verifyMineruBundle(record.sourceBinding,
    { directory: join(dir, 'mineru-data'), storePath: join(dir, 'db.sqlite') }), true)
  assert.deepEqual(await readFile(record.sourceBinding.sourcePath), pdf)
  const middle = JSON.parse(await readFile(join(record.sourceBinding.bundlePath, 'middle_json.json')))
  assert.equal(middle.schema, 'docvortex.middle')
  assert.deepEqual(await readFile(join(record.sourceBinding.bundlePath, 'images', 'page_0_image_1.png')),
    Buffer.from([1, 2, 3]))
  const exported = await app.exporter.exportDocument(document.id, { contentMode: 'source',
    outputs: [{ format: 'md' }, { format: 'json' }] })
  const output = JSON.parse(await readFile(exported.artifacts.find(a => a.format === 'json').path))
  assert.equal(output.contentMode, 'source')
  assert.equal(output.units.length, 3)
  assert.equal(app.records.listSnapshots(document.id).length, 1)
  assert.equal(app.records.listTasks().filter(task => task.kind === 'translate').length, 0)
  await app.dispose()
  const reopened = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  await reopened.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), storePath: join(dir, 'db.sqlite'),
    command: process.execPath, runner })
  assert.equal(reopened.records.getDocument(document.id).sourceAdapterId, 'mineru')
  await reopened.dispose()
})

test('managed MinerU probes without importing and binds replay to its delivery', async t => {
  const dir = await fixture(t)
  const selectedRunner = await fakeRunner(dir)
  const store = join(dir, 'db.sqlite')
  const firstId = 'a'.repeat(64)
  const app = await createFixtureApp(t, { store })
  await app.ctx.plugin(MinerUSource, { command: process.execPath, runner: selectedRunner,
    modelDirs: { mineru: join(dir, 'local-models') }, deliveryId: firstId })
  assert.equal(app.parse.componentStatus().mineru.state, 'unchecked')
  await app.parse.probeComponents('mineru')
  assert.equal(app.parse.componentStatus().mineru.state, 'ready')
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'managed-mineru' })
  assert.equal((await app.tasks.wait(admitted.taskId)).state, 'succeeded')
  const document = app.records.listDocuments()[0]
  const binding = app.records.record(document.id).sourceBinding
  assert.equal(binding.deliveryId, firstId)
  assert.equal(await verifyMineruBundle(binding, { directory: join(dir, 'mineru'), storePath: store }), true)
  await app.dispose()
  const restored = await createFixtureApp(t, { store })
  await restored.ctx.plugin(MinerUSource, { command: process.execPath, runner: selectedRunner,
    modelDirs: { mineru: join(dir, 'local-models') }, deliveryId: 'b'.repeat(64) })
  assert.throws(() => restored.outputs.adapters.get('mineru-pdf').validateExport({
    contentMode: 'accepted-translation', binding,
  }), { code: 'PRECONDITION_FAILED' })
  assert.doesNotThrow(() => restored.outputs.adapters.get('mineru-pdf').validateExport({
    contentMode: 'source', binding,
  }))
  assert.equal((await restored.parse.parse({ format: 'txt', content: 'Still usable.' })).format, 'txt')
})

test('MinerU exports exact direct-run text through its own PDF, MD and JSON paths', async t => {
  const dir = await fixture(t)
  const runner = await fakeRunner(dir)
  const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), command: process.execPath, runner })
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'direct-mineru' })
  const imported = await app.tasks.wait(admitted.taskId)
  assert.equal(imported.state, 'succeeded')
  const { document } = imported.result
  let calls = 0
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    preflight() {}
    translate({ basis }) { calls++; return { text: '直译' + basis.sourceText, modelId: 'fixture' } }
  }
  await app.ctx.plugin(Model)
  const { taskId } = await app.operations.invoke('translate', { docId: document.id, mode: 'direct', targetLang: 'zh' })
  assert.equal((await app.tasks.wait(taskId)).state, 'succeeded')
  const result = await app.operations.invoke('listDirectTranslationUnits', { docId: document.id, translationTaskId: taskId })
  assert.deepEqual([...result.outputFormats].sort(), ['json', 'md', 'pdf'])
  assert.equal(result.items[1].decision.type, 'keepOriginal')
  const queued = await app.operations.invoke('exportDocument', { docId: document.id, contentMode: 'direct-translation',
    translationTaskId: taskId, targetLang: 'zh', outputs: ['pdf', 'md', 'json'].map(format => ({ format })) })
  const output = await app.tasks.wait(queued.taskId)
  assert.equal(output.state, 'succeeded', output.error?.message)
  assert.ok(output.artifacts.every(item => item.translationTaskId === taskId && item.snapshotId === queued.snapshotId))
  const bytes = await readFile(output.artifacts.find(item => item.format === 'pdf').path, 'utf8')
  assert.match(bytes, /直译A\|直译B/)
  const project = await app.records.createProject('MinerU')
  await app.operations.invoke('addProjectDocument', { docId: document.id, projectId: project.id })
  const applied = await app.operations.invoke('applyDirectTranslation', {
    projectId: project.id, docId: document.id, targetLang: 'zh', translationTaskId: taskId,
  })
  assert.equal(applied.added, 2)
  const row = app.records.listUnits(document.id, { targetLang: 'zh' })[0]
  await app.records.writeRevision(row.id, { targetLang: 'zh', text: '校订A', baseRevisionId: row.draftRevisionId })
  const saved = await app.exporter.exportDocument(document.id, {
    contentMode: 'current-translation', targetLang: 'zh', outputs: [{ format: 'pdf' }],
  })
  assert.match(await readFile(saved.artifacts[0].path, 'utf8'), /校订A\|直译B/)
  assert.equal(calls, 2)
  assert.ok(app.records.listUnits(document.id, { targetLang: 'zh' }).every(unit => !unit.acceptedRevisionId))
})

test('MinerU rejects a saved MiddleJson from another producer version', async t => {
  const dir = await fixture(t)
  const runner = await fakeRunner(dir, { producerVersion: '4.0.9' })
  const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'),
    command: process.execPath, runner })
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'wrong-producer' })
  const task = await app.tasks.wait(admitted.taskId)
  assert.equal(task.state, 'failed')
  assert.equal(app.records.listDocuments().length, 0)
  assert.deepEqual(await readdir(join(dir, 'mineru-data', 'work')), [])
})

test('MinerU nested chart captions and footnotes remain in frozen source MD/JSON', async t => {
  const dir = await fixture(t)
  const runner = await fakeRunner(dir, { nested: true })
  const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), command: process.execPath, runner })
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'nested' })
  const imported = await app.tasks.wait(admitted.taskId)
  assert.equal(imported.state, 'succeeded', JSON.stringify(imported))
  const docId = imported.result.document.id
  const record = app.records.record(docId)
  assert.equal(record.sourceBinding.projectionVersion, 2)
  assert.deepEqual(record.units.map(unit => unit.sourceText),
    ['A', '[image]', 'B', 'Chart caption', 'Table body', 'Chart source'])
  assert.equal(record.units[3].kind, 'caption')
  assert.equal(record.units[3].locator.childOrder, 0)
  assert.equal(record.units[3].locator.childType, 'chart_caption')
  assert.equal(record.units[3].locator.part, 'caption')
  assert.equal(record.units[5].locator.childOrder, 2)
  assert.equal(record.units[5].locator.part, 'footnote')
  const exported = await app.exporter.exportDocument(docId, { contentMode: 'source',
    outputs: [{ format: 'md' }, { format: 'json' }] })
  const markdown = await readFile(exported.artifacts.find(item => item.format === 'md').path, 'utf8')
  const json = JSON.parse(await readFile(exported.artifacts.find(item => item.format === 'json').path))
  assert.match(markdown, /Chart caption/)
  assert.match(markdown, /Chart source/)
  assert.deepEqual(json.units.map(unit => unit.sourceText), record.units.map(unit => unit.sourceText))
  assert.equal(new Set(exported.artifacts.map(item => item.snapshotId)).size, 1)
  assert.equal(app.records.listTasks().filter(task => task.kind === 'translate').length, 0)
  for (const [unitIndex, text] of [[3, '图注译文'], [5, '脚注译文']]) {
    const revision = await app.records.writeRevision(record.units[unitIndex].id,
      { targetLang: 'zh', text, baseRevisionId: null })
    await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
  }
  const accepted = await app.exporter.exportDocument(docId, { targetLang: 'zh',
    onMissingAccepted: 'skip', outputs: [{ format: 'pdf' }, { format: 'md' }, { format: 'json' }] })
  assert.match((await readFile(accepted.artifacts.find(item => item.format === 'pdf').path)).toString(),
    /图注译文\|脚注译文/)
  assert.equal(new Set(accepted.artifacts.map(item => item.snapshotId)).size, 1)
  const middle = JSON.parse(await readFile(join(record.sourceBinding.bundlePath, 'middle_json.json')))
  const structured = JSON.parse(await readFile(join(record.sourceBinding.bundlePath, 'structured_content.json')))
  assert.deepEqual(projectStructured(middle, structured, record.sourceBinding.bundlePath,
    record.sourceBinding.files, { projectionVersion: 1 }).units.map(unit => unit.sourceText),
  ['A', '[image]', 'B', 'Table body'])
  const legacy = projectStructured(middle, structured, record.sourceBinding.bundlePath,
    record.sourceBinding.files, { projectionVersion: 1 })
  legacy.sourceBinding = structuredClone(record.sourceBinding)
  delete legacy.sourceBinding.projectionVersion
  Object.assign(legacy, { sourceAdapterId: 'mineru', sourceAdapterVersion: '0.1.0',
    bindingSchemaVersion: 1, availableOutputs: ['pdf', 'md', 'json'] })
  const old = await app.records.persistParsed({ format: 'pdf' },
    { sourceId: 'nested-before-caption-fix', language: 'en', origin: 'cli' }, legacy)
  const oldTitle = app.records.listUnits(old.document.id, { targetLang: 'zh' })[0]
  const oldRevision = await app.records.writeRevision(oldTitle.id,
    { targetLang: 'zh', text: '旧版标题', baseRevisionId: null })
  await app.records.acceptRevision(oldRevision.id, { expectedAcceptedRevisionId: null })
  const oldOutput = await app.exporter.exportDocument(old.document.id, { targetLang: 'zh',
    onMissingAccepted: 'skip', outputs: [{ format: 'pdf' }] })
  assert.match((await readFile(oldOutput.artifacts[0].path)).toString(), /旧版标题/)
  middle.pages[0].blocks[3].content.splice(0, 1)
  assert.throws(() => projectStructured(middle, structured, record.sourceBinding.bundlePath,
    record.sourceBinding.files), { code: 'UPSTREAM_FAILURE' })
})

test('MinerU PDF output replays frozen accepted text without a translation call', async t => {
  const dir = await fixture(t)
  const runner = await fakeRunner(dir)
  const store = join(dir, 'db.sqlite'), directory = join(dir, 'mineru-data')
  let app = await createFixtureApp(t, { store })
  await app.ctx.plugin(MinerUSource, { directory, command: process.execPath, runner })
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'synthetic' })
  const imported = await app.tasks.wait(admitted.taskId)
  assert.equal(imported.state, 'succeeded')
  assert.equal(app.outputs.adapters.get('mineru-pdf').status().state, 'unchecked')
  const docId = imported.result.document.id
  const source = await app.exporter.exportDocument(docId, { contentMode: 'source',
    outputs: [{ format: 'pdf' }] })
  assert.equal(source.artifacts[0].adapterId, 'mineru-pdf')
  assert.deepEqual(await readFile(source.artifacts[0].path), pdf)
  const units = app.records.listUnits(docId, { targetLang: 'zh' }).filter(unit => unit.translatable)
  const accepted = []
  for (const [index, unit] of units.entries()) {
    const revision = await app.records.writeRevision(unit.id, { targetLang: 'zh',
      text: `译文${index}`, baseRevisionId: null })
    await app.records.acceptRevision(revision.id, { expectedAcceptedRevisionId: null })
    accepted.push(revision)
  }
  const first = await app.exporter.exportDocument(docId, { targetLang: 'zh',
    outputs: [{ format: 'pdf' }, { format: 'md' }, { format: 'json' }] })
  const pdfBytes = await readFile(first.artifacts.find(artifact => artifact.format === 'pdf').path)
  assert.equal(app.outputs.adapters.get('mineru-pdf').status().state, 'ready')
  assert.match(pdfBytes.toString(), /译文0\|译文1/)
  assert.equal(first.artifacts.find(artifact => artifact.format === 'pdf').adapterId, 'mineru-pdf')
  assert.deepEqual(new Set(first.artifacts.map(artifact => artifact.snapshotId)), new Set([first.snapshotId]))
  const newer = await app.records.writeRevision(units[0].id, { targetLang: 'zh',
    text: '新版译文', baseRevisionId: accepted[0].id })
  await app.records.acceptRevision(newer.id, { expectedAcceptedRevisionId: accepted[0].id })
  await app.dispose()
  app = await createFixtureApp(t, { store })
  await app.ctx.plugin(MinerUSource, { directory, command: process.execPath, runner })
  const replay = await app.exporter.exportDocument(docId, { targetLang: 'zh', snapshotId: first.snapshotId,
    outputs: [{ format: 'pdf' }] })
  assert.deepEqual(await readFile(replay.artifacts[0].path), pdfBytes)
  const current = await app.exporter.exportDocument(docId, { targetLang: 'zh',
    outputs: [{ format: 'pdf' }] })
  assert.match((await readFile(current.artifacts[0].path)).toString(), /新版译文/)
  assert.equal(app.records.listTasks().filter(task => task.kind === 'translate').length, 0)
  const frozen = app.records.resolveSnapshot(docId, first.snapshotId)
  frozen.units[0].unit.locator.bbox[0] += 1
  await assert.rejects(app.outputs.adapters.get('mineru-pdf').rebuild(frozen),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(app.outputs.adapters.get('mineru-pdf').status().state, 'unchecked')
  const future = app.records.resolveSnapshot(docId, first.snapshotId)
  future.sourceBinding.projectionVersion = 3
  await assert.rejects(app.outputs.get('pdf', { binding: future.sourceBinding }).rebuild(future),
    { code: 'PRECONDITION_FAILED', message: 'MinerU translation projection does not match source' })
  future.sourceBinding.projectionVersion = 6
  await assert.rejects(app.outputs.get('pdf', { binding: future.sourceBinding }).rebuild(future),
    { code: 'PRECONDITION_FAILED', message: 'MinerU text projection version is unsupported' })
  future.sourceBinding.projectionVersion = '2'
  await assert.rejects(app.outputs.get('pdf', { binding: future.sourceBinding }).rebuild(future),
    { code: 'PRECONDITION_FAILED', message: 'MinerU text projection version is unsupported' })
  const canceled = new AbortController()
  canceled.abort()
  await assert.rejects(app.outputs.get('pdf', { binding: frozen.sourceBinding })
    .rebuild(frozen, { signal: canceled.signal }), error =>
    error.code === 'PRECONDITION_FAILED' && error.details?.canceled === true)
  await app.dispose()
  app = await createFixtureApp(t, { store })
  await app.ctx.plugin(MinerUSource, { directory, command: '/missing/mineru/python' })
  const originalWithoutRuntime = await app.exporter.exportDocument(docId, { contentMode: 'source',
    outputs: [{ format: 'pdf' }] })
  assert.deepEqual(await readFile(originalWithoutRuntime.artifacts[0].path), pdf)
  await assert.rejects(app.exporter.exportDocument(docId, { targetLang: 'zh', snapshotId: first.snapshotId,
    outputs: [{ format: 'pdf' }] }), { code: 'COMPONENT_MISSING' })
  assert.equal(app.outputs.adapters.get('mineru-pdf').status().state, 'unavailable')
  const binding = app.records.record(docId).sourceBinding
  await rm(join(binding.bundlePath, 'images', 'page_0_image_1.png'))
  await assert.rejects(app.outputs.adapters.get('mineru-pdf').rebuild(frozen),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(app.outputs.adapters.get('mineru-pdf').status().state, 'unchecked')
  assert.deepEqual(await readFile(originalWithoutRuntime.artifacts[0].path), pdf)
  await app.dispose()
})

test('DSH profile loads a locally installed package, and disabling its row preserves other sources', async t => {
  const dir = await fixture(t)
  const settingsDir = join(dir, 'settings')
  const store = join(dir, 'db.sqlite')
  let app = await createFixtureApp(t, { store, settingsDir })
  await app.dispose()
  const packageDir = join(settingsDir, 'node_modules', '@ivoraige', 'mineru-source')
  await mkdir(join(settingsDir, 'node_modules', '@ivoraige'), { recursive: true })
  await cp(new URL('../plugins/mineru/', import.meta.url), packageDir, { recursive: true })
  assert.equal(AppBoot.getDshRuntimeVersion(), '0.2.0-rc.2')
  const runner = await fakeRunner(dir)
  const patch = disabled => JSON.stringify([{ insert: [{ id: 'mineru-source',
    name: './node_modules/@ivoraige/mineru-source/index.mjs', disabled, config: {
      directory: join(dir, 'mineru-data'), storePath: store, command: process.execPath, runner,
    } }] }])
  await writeFile(join(settingsDir, 'cordis.patch.yml'), patch(false))
  app = await createFixtureApp(t, { store, settingsDir })
  assert.equal(app.parse.adapters.has('mineru'), true)
  await app.dispose()
  const manifestPath = join(packageDir, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  await writeFile(manifestPath, JSON.stringify({ ...manifest,
    peerDependencies: { '@deepseek-ai/dsh-app-boot': '0.0.0' } }))
  app = await createFixtureApp(t, { store, settingsDir })
  assert.equal(app.parse.adapters.has('mineru'), false)
  assert.equal(app.parse.adapters.has('txt'), true)
  await app.dispose()
  await writeFile(manifestPath, JSON.stringify(manifest))
  await writeFile(join(settingsDir, 'cordis.patch.yml'), patch(true))
  app = await createFixtureApp(t, { store, settingsDir })
  assert.equal(app.parse.adapters.has('mineru'), false)
  assert.equal(app.parse.adapters.has('txt'), true)
  await app.dispose()
})

test('a second store cannot claim the first store\'s saved bundle', async t => {
  const dir = await fixture(t)
  const runner = await fakeRunner(dir)
  const root = join(dir, 'shared-mineru-data')
  const bindings = []
  for (const store of ['first.sqlite', 'second.sqlite']) {
    const storePath = join(dir, store)
    const app = await createFixtureApp(t, { store: storePath })
    await app.ctx.plugin(MinerUSource, { directory: root, storePath, command: process.execPath, runner })
    const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
      contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'synthetic' })
    assert.equal((await app.tasks.wait(admitted.taskId)).state, 'succeeded')
    bindings.push(app.records.record(app.records.listDocuments()[0].id).sourceBinding)
    await app.dispose()
  }
  assert.notEqual(bindings[0].bundlePath, bindings[1].bundlePath)
  await assert.rejects(verifyMineruBundle(bindings[0], { directory: root, storePath: join(dir, 'second.sqlite') }),
    { code: 'PRECONDITION_FAILED' })
  await rm(join(bindings[0].bundlePath, 'images', 'page_0_image_1.png'))
  await assert.rejects(verifyMineruBundle(bindings[0], { directory: root, storePath: join(dir, 'first.sqlite') }),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(await verifyMineruBundle(bindings[1], { directory: root, storePath: join(dir, 'second.sqlite') }), true)
})

test('failed existing-bundle reuse preserves rename and verification causes', async t => {
  const dir = await fixture(t)
  const runner = await fakeRunner(dir)
  const store = join(dir, 'db.sqlite')
  const app = await createFixtureApp(t, { store })
  await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), command: process.execPath, runner })
  const first = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'reuse' })
  const imported = await app.tasks.wait(first.taskId)
  assert.equal(imported.state, 'succeeded')
  const binding = app.records.record(imported.result.document.id).sourceBinding
  await rm(join(binding.bundlePath, 'images', 'page_0_image_1.png'))
  const adapter = app.parse.adapters.get('mineru')
  await assert.rejects(adapter.import({ content: pdf }, () => { throw new Error('unexpected persist') }, () => true),
    error => error.code === 'PRECONDITION_FAILED' &&
      ['EEXIST', 'ENOTEMPTY', 'EACCES', 'EPERM'].includes(error.cause?.errors?.[0]?.code) &&
      error.cause?.errors?.[1]?.code === 'PRECONDITION_FAILED')
  assert.deepEqual(await readdir(join(dir, 'mineru-data', 'work')), [])
})

test('case-distinct store files never share a MinerU bundle on a case-sensitive directory', async t => {
  const dir = await fixture(t)
  const stores = [join(dir, 'A.sqlite'), join(dir, 'a.sqlite')]
  for (const store of stores) await writeFile(store, '')
  const names = await readdir(dir)
  if (!names.includes('A.sqlite') || !names.includes('a.sqlite'))
    return t.skip('filesystem does not distinguish store filename case')
  const runner = await fakeRunner(dir)
  const root = join(dir, 'shared-mineru-data')
  const bindings = []
  for (const store of stores) {
    const app = await createFixtureApp(t, { store })
    await app.ctx.plugin(MinerUSource, { directory: root, storePath: store,
      command: process.execPath, runner })
    const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
      contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'synthetic' })
    const task = await app.tasks.wait(admitted.taskId)
    assert.equal(task.state, 'succeeded')
    bindings.push(app.records.record(task.result.document.id).sourceBinding)
    await app.dispose()
  }
  assert.notEqual(bindings[0].bundlePath, bindings[1].bundlePath)
  await assert.rejects(verifyMineruBundle(bindings[0], { directory: root, storePath: stores[1] }),
    { code: 'PRECONDITION_FAILED' })
  assert.equal(await verifyMineruBundle(bindings[1], { directory: root, storePath: stores[1] }), true)
})

test('physical store identity survives an aliased parent but rejects another owner', async t => {
  if (process.platform === 'win32') return t.skip('directory symlink permissions vary on Windows')
  const dir = await fixture(t)
  const physical = join(dir, 'physical')
  const alias = join(dir, 'alias')
  await mkdir(physical)
  await symlink(physical, alias, 'dir')
  const store = join(alias, 'db.sqlite')
  const root = join(alias, 'mineru-data')
  const runner = await fakeRunner(dir)
  const app = await createFixtureApp(t, { store })
  await app.ctx.plugin(MinerUSource, { directory: root, storePath: store,
    command: process.execPath, runner })
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'synthetic' })
  assert.equal((await app.tasks.wait(admitted.taskId)).state, 'succeeded')
  const binding = app.records.record(app.records.listDocuments()[0].id).sourceBinding
  assert.equal(await verifyMineruBundle(binding, { directory: root, storePath: store }), true)
  await assert.rejects(verifyMineruBundle(binding, { directory: root, storePath: join(dir, 'other.sqlite') }),
    { code: 'PRECONDITION_FAILED' })
  await app.dispose()
})

test('managed work and sources symlinks cannot write outside the bundle root', async t => {
  if (process.platform === 'win32') return t.skip('symlink permissions vary on Windows')
  const dir = await fixture(t)
  const runner = await fakeRunner(dir)
  for (const child of ['work', 'sources']) {
    const root = join(dir, `mineru-${child}`)
    const outside = join(dir, `outside-${child}`)
    await mkdir(root)
    await mkdir(outside)
    await writeFile(join(outside, 'marker'), 'keep')
    await symlink(outside, join(root, child), 'dir')
    const store = join(dir, `${child}.sqlite`)
    const app = await createFixtureApp(t, { store })
    await app.ctx.plugin(MinerUSource, { directory: root, storePath: store,
      command: process.execPath, runner })
    const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
      contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'synthetic' })
    const task = await app.tasks.wait(admitted.taskId)
    assert.equal(task.state, 'failed', `${child}: ${JSON.stringify(task)}`)
    assert.equal(await readFile(join(outside, 'marker'), 'utf8'), 'keep')
    assert.deepEqual(await readdir(outside), ['marker'])
    assert.equal(app.records.listDocuments().length, 0)
    await app.dispose()
  }
})

test('sidecar diagnostics stay out of task and adapter status but remain in local diagnostics', async t => {
  const dir = await fixture(t)
  const runner = join(dir, 'failed-runner.mjs')
  await writeFile(runner, `import { createInterface } from 'node:readline';
for await (const line of createInterface({input:process.stdin})) {
 const req=JSON.parse(line);
 if (req.method==='handshake') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{protocolVersion:1,capabilities:{parse:['pdf']}}})+'\\n');
 else if (req.method==='configure') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{}})+'\\n');
 else if (req.method==='shutdown') { process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:null})+'\\n'); break; }
 else { process.stderr.write('SENTINEL_PRIVATE_SOURCE'); process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,error:{code:-32001,message:'SENTINEL_PRIVATE_SOURCE',diagnostic:'SENTINEL_PRIVATE_SOURCE'}})+'\\n'); }
}`)
  const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), storePath: join(dir, 'db.sqlite'),
    command: process.execPath, runner })
  let logged = ''
  t.mock.method(console, 'error', (...parts) => { logged += parts.join(' ') })
  const admitted = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en' })
  const task = await app.tasks.wait(admitted.taskId)
  assert.equal(task.state, 'failed')
  assert.doesNotMatch(JSON.stringify(task), /SENTINEL_PRIVATE_SOURCE/)
  assert.doesNotMatch(JSON.stringify(app.parse.componentStatus()), /SENTINEL_PRIVATE_SOURCE/)
  assert.match(logged, /SENTINEL_PRIVATE_SOURCE/)
  await app.dispose()
})

test('structured projection follows real MinerU ordered type/bbox identity without a structured index', () => {
  const middle = { schema: 'docvortex.middle', schema_version: '2.0', pages: [{ page_idx: 0,
    blocks: [{ type: 'doc_title', index: 0, bbox: [1, 2, 3, 4], content: [{ type: 'text', content: 'Title' }] },
      { type: 'paragraph_title', index: 2, bbox: [1, 5, 3, 6], content: [{ type: 'text', content: 'Section' }] }] }] }
  const structured = { pages: [{ page_idx: 0, blocks: [
    { type: 'doc_title', bbox: [1, 2, 3, 4], content: 'Title' },
    { type: 'paragraph_title', bbox: [1, 5, 3, 6], content: 'Section' }] }] }
  const projected = projectStructured(middle, structured, '/bundle', [])
  assert.deepEqual(projected.units.map(unit => [unit.kind, unit.translatable, unit.locator.index]),
    [['heading', true, 0], ['heading', true, 2]])
  assert.throws(() => projectStructured(
    { schema: 'docvortex.middle', schema_version: '2.0', pages: [{ page_idx: 0,
      blocks: [{ type: 'text', index: 1, bbox: [1, 2, 3, 4] }] }] },
    { pages: [{ page_idx: 0, blocks: [{ type: 'text', bbox: [1, 2, 3, 5], content: 'wrong' }] }] },
    '/bundle', []), { code: 'UPSTREAM_FAILURE' })
})

test('MinerU annotation projection follows upstream index order and retains rendered Markdown', () => {
  const bbox = [0.1, 0.1, 0.9, 0.9]
  const middle = { schema: 'docvortex.middle', schema_version: '2.0', pages: [{ page_idx: 0,
    blocks: [{ type: 'table', index: 9, bbox, content: [
      { type: 'table_caption', index: 10, content: [{ type: 'text', content: 'Later' }] },
      { type: 'table_caption', index: 8, content: [{ type: 'text', content: 'A*B' }] },
      { type: 'table_body', index: 9, content: '<table/>' },
    ] }] }] }
  const structured = { pages: [{ page_idx: 0, blocks: [{ type: 'table', bbox,
    content: 'Table body', captions: [{ content: 'A\\*B' }, { content: 'Later' }], footnotes: [] }] }] }
  const units = projectStructured(middle, structured, '/bundle', []).units
  assert.deepEqual(units.map(unit => unit.sourceText), ['A\\*B', 'Later', 'Table body'])
  assert.deepEqual(units.slice(0, 2).map(unit => unit.locator.childOrder), [1, 0])
  assert.deepEqual(units.slice(0, 2).map(unit => unit.locator.itemIndex), [0, 1])
  structured.pages[0].blocks[0].captions.pop()
  assert.throws(() => projectStructured(middle, structured, '/bundle', []),
    { code: 'UPSTREAM_FAILURE' })
  structured.pages[0].blocks[0].captions.push({ content: '' })
  assert.deepEqual(projectStructured(middle, structured, '/bundle', []).units.map(unit => unit.sourceText),
    ['A\\*B', 'Table body'])
  for (const type of ['caption', 'other_caption', 'image_caption']) {
    middle.pages[0].blocks[0].content.push({ type, content: [{ type: 'text', content: 'Unmapped' }] })
    assert.throws(() => projectStructured(middle, structured, '/bundle', []),
      { code: 'UPSTREAM_FAILURE' })
    middle.pages[0].blocks[0].content.pop()
  }
  middle.pages[0].blocks[0].content.push({ type: 'other_caption', content: [] })
  assert.deepEqual(projectStructured(middle, structured, '/bundle', []).units.map(unit => unit.sourceText),
    ['A\\*B', 'Table body'])
})

test('MinerU preserves cancellation after a sidecar has returned saved data', async t => {
  const dir = await fixture(t)
  const controller = new AbortController()
  let adapter
  const client = { close: async () => {}, request: async (_method, params) => {
    const output = params.options.outputDir
    const blocks = [{ type: 'text', index: 0, bbox: [1, 2, 3, 4],
      content: [{ type: 'text', content: 'Source' }] }]
    await writeFile(join(output, 'middle_json.json'), JSON.stringify({ schema: 'docvortex.middle',
      schema_version: '2.0', metadata: { producer: { version: '4.0.10' } },
      pages: [{ page_idx: 0, blocks }] }))
    await writeFile(join(output, 'structured_content.json'), JSON.stringify({ pages: [{ page_idx: 0,
      blocks: [{ type: 'text', bbox: [1, 2, 3, 4], content: 'Source' }] }] }))
    await writeFile(join(output, 'markdown.md'), 'Source')
    controller.abort()
    return { doc: { engineVersion: '4.0.10', schema: 'docvortex.middle', schemaVersion: '2.0' } }
  } }
  const ctx = { get: key => ({
    'ivoraige.storePath': join(dir, 'db.sqlite'),
    'ivoraige.sidecarFactory': { create: () => client },
    'ivoraige.parse': { register: value => { adapter = value } },
    'ivoraige.outputs': { register: () => {} },
  })[key], effect: callback => callback() }
  MinerUSource(ctx, { directory: join(dir, 'mineru-data') })
  let persisted = false
  await assert.rejects(adapter.import({ content: pdf, signal: controller.signal },
    async () => { persisted = true }, () => false), error =>
    error.code === 'UPSTREAM_FAILURE' && error.details.canceled === true && error.cause?.name === 'AbortError')
  assert.equal(persisted, false)
  assert.deepEqual(await readdir(join(dir, 'mineru-data', 'work')), [])
})

test('MinerU keeps cancellation on a local typed error after sidecar response', async t => {
  const dir = await fixture(t)
  const controller = new AbortController()
  let adapter
  const ctx = { get: key => ({
    'ivoraige.storePath': join(dir, 'db.sqlite'),
    'ivoraige.sidecarFactory': { create: () => ({ close: async () => {}, request: async () => {
      controller.abort()
      return { doc: { engineVersion: 'unexpected', schema: 'docvortex.middle', schemaVersion: '2.0' } }
    } }) },
    'ivoraige.parse': { register: value => { adapter = value } },
    'ivoraige.outputs': { register: () => {} },
  })[key], effect: callback => callback() }
  MinerUSource(ctx, { directory: join(dir, 'mineru-data') })
  await assert.rejects(adapter.import({ content: pdf, signal: controller.signal },
    () => { throw new Error('unexpected persist') }, () => false), error =>
    error.code === 'UPSTREAM_FAILURE' && error.details.canceled === true &&
    error.message === 'MinerU response version is incompatible')
  assert.deepEqual(await readdir(join(dir, 'mineru-data', 'work')), [])
})

test('MinerU reports only fixed component-version diagnostics', async t => {
  const dir = await fixture(t)
  for (const [component, reason, expected] of [
    ['docvortex', 'missing', 'DocVortex 0.6.21 is not installed'],
    ['docvortex', 'incompatible', 'DocVortex 0.6.21 is required'],
    ['unknown', 'missing', 'MinerU runtime or local assets are unavailable'],
  ]) {
    let adapter
    const ctx = { get: key => ({
      'ivoraige.storePath': join(dir, 'db.sqlite'),
      'ivoraige.sidecarFactory': { create: () => ({ close: async () => {}, request: async () => {
        throw Object.assign(new Error('SENTINEL_PRIVATE_PATH'), { code: 'COMPONENT_MISSING',
          details: { sidecarCode: -32002, sidecarData: { component, reason } } })
      } }) },
      'ivoraige.parse': { register: value => { adapter = value } },
      'ivoraige.outputs': { register: () => {} },
    })[key], effect: callback => callback() }
    MinerUSource(ctx, { directory: join(dir, `mineru-${component}-${reason}`) })
    await assert.rejects(adapter.import({ content: pdf },
      () => { throw new Error('unexpected persist') }, () => false), error =>
      error.code === 'COMPONENT_MISSING' && error.message === expected &&
      error.cause?.message === 'SENTINEL_PRIVATE_PATH' &&
      !JSON.stringify(error.details).includes('SENTINEL_PRIVATE_PATH'))
    assert.equal(adapter.status().message, expected)
  }
})

test('fixture closes an open SQLite owner before removing its directory', async t => {
  let dir
  await t.test('open owner', async nested => {
    dir = await fixture(nested)
    await createFixtureApp(nested, { store: join(dir, 'db.sqlite') })
  })
  await assert.rejects(readFile(join(dir, 'db.sqlite')), { code: 'ENOENT' })
})

test('Python runner handshakes before recognizing MinerU and never emits a raw traceback as a message', t => {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const probe = spawnSync(python, ['--version'], { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) return t.skip('Python is unavailable')
  const runner = new URL('../plugins/mineru/runner.py', import.meta.url)
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'handshake', params: { protocolVersion: 99 } },
    { jsonrpc: '2.0', id: 2, method: 'handshake', params: { protocolVersion: 1 } },
    { jsonrpc: '2.0', id: 3, method: 'parse', params: { path: '/missing.pdf' } },
    { jsonrpc: '2.0', id: 4, method: 'shutdown', params: {} },
  ].map(value => JSON.stringify(value)).join('\n') + '\n'
  const result = spawnSync(python, [fileURLToPath(runner)], { input, encoding: 'utf8' })
  assert.equal(result.status, 0)
  const messages = result.stdout.trim().split('\n').map(JSON.parse)
  assert.equal(messages.length, 4)
  assert.equal(messages[0].error.code, -32002)
  assert.equal(messages[1].result.protocolVersion, 1)
  assert.equal(messages[2].error.code, -32002)
  assert.doesNotMatch(messages[2].error.message, /Traceback|\/missing\.pdf/)
})

test('Python runner rejects DocVortex drift before any parse side effect', t => {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const probe = spawnSync(python, ['--version'], { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) return t.skip('Python is unavailable')
  const runner = fileURLToPath(new URL('../plugins/mineru/runner.py', import.meta.url))
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'handshake', params: { protocolVersion: 1 } },
    { jsonrpc: '2.0', id: 2, method: 'configure', params: {} },
    { jsonrpc: '2.0', id: 3, method: 'shutdown', params: {} },
  ].map(value => JSON.stringify(value)).join('\n') + '\n'
  const script = `import importlib.metadata as metadata, runpy, sys\n` +
    `def selected(name):\n` +
    `    if name == 'docvortex' and sys.argv[2] == 'missing': raise metadata.PackageNotFoundError(name)\n` +
    `    return {'mineru':'4.0.10','docvortex':sys.argv[2]}[name]\n` +
    `metadata.version = selected\n` +
    `runpy.run_path(sys.argv[1], run_name='__main__')\n`
  for (const [version, expected] of [['0.6.21', true], ['0.6.22', false], ['missing', false]]) {
    const result = spawnSync(python, ['-c', script, runner, version], { input, encoding: 'utf8' })
    assert.equal(result.status, 0)
    const messages = result.stdout.trim().split('\n').map(JSON.parse)
    assert.equal(messages.length, 3)
    assert.equal(messages[1].error === undefined, expected)
    if (!expected) {
      assert.equal(messages[1].error.code, -32002)
      assert.deepEqual(messages[1].error.data, { component: 'docvortex',
        reason: version === 'missing' ? 'missing' : 'incompatible' })
    }
  }
})

test('Python runner checks the saved MiddleJson producer, not only its response pin', t => {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const probe = spawnSync(python, ['--version'], { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) return t.skip('Python is unavailable')
  const runner = fileURLToPath(new URL('../plugins/mineru/runner.py', import.meta.url))
  const script = `import importlib.util,json,sys,tempfile,types\n` +
    `from pathlib import Path\n` +
    `spec=importlib.util.spec_from_file_location('mineru_runner',sys.argv[1])\n` +
    `module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);module.CONFIGURED=True\n` +
    `parser=types.ModuleType('mineru.parser');writer=types.ModuleType('mineru.parser.writer')\n` +
    `writer.FileBasedDataWriter=lambda output: output\n` +
    `middle={'schema':'docvortex.middle','schema_version':'2.0','metadata':{'producer':{'version':'4.0.9'}}}\n` +
    `parser.parse=lambda path,tier,ocr_mode: types.SimpleNamespace(save=lambda output: Path(output,'middle_json.json').write_text(json.dumps(middle)))\n` +
    `pages=types.ModuleType('pdf_pages');pages.PdfInputError=ValueError;pages.parse_pages=lambda path,work,tier,mode,ocr_tier: (parser.parse(path,tier,mode),{})\n` +
    `recovery=types.ModuleType('pdf_recovery');recovery.recover_layout=lambda result,plan,ocr: {}\n` +
    `sys.modules.update({'mineru':types.ModuleType('mineru'),'mineru.parser':parser,'mineru.parser.writer':writer,'pdf_pages':pages,'pdf_recovery':recovery})\n` +
    `with tempfile.TemporaryDirectory() as directory:\n` +
    `    source=Path(directory,'source.pdf');source.write_bytes(b'%PDF-1.4')\n` +
    `    try: module.parse({'path':str(source),'options':{'outputDir':directory,'tier':'flash','ocrMode':'auto'}})\n` +
    `    except module.SidecarError as error: assert 'version is incompatible' in str(error)\n` +
    `    else: raise AssertionError('wrong producer was accepted')\n`
  const result = spawnSync(python, ['-c', script, runner], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('Python replay rejects complex inline text and reads only inventoried assets', t => {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const probe = spawnSync(python, ['--version'], { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) return t.skip('Python is unavailable')
  const check = fileURLToPath(new URL('./mineru-runner-rebuild.py', import.meta.url))
  const runner = fileURLToPath(new URL('../plugins/mineru/runner.py', import.meta.url))
  const result = spawnSync(python, [check, runner], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /frozen span and asset guards passed/)
})

test('sidecar cancellation waits for a delayed child exit', async t => {
  if (process.platform === 'win32') return t.skip('SIGTERM delay probe is Unix-specific')
  const dir = await fixture(t)
  const runner = join(dir, 'delayed-runner.mjs')
  const started = join(dir, 'started')
  const exited = join(dir, 'exited')
  await writeFile(runner, `import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
const started=${JSON.stringify(started)}, exited=${JSON.stringify(exited)};
for await (const line of createInterface({input:process.stdin})) {
 const req=JSON.parse(line);
 if(req.method==='handshake') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{protocolVersion:1}})+'\\n');
 else if(req.method==='configure') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{}})+'\\n');
 else if(req.method==='parse') {
   process.on('SIGTERM',()=>setTimeout(async()=>{await writeFile(exited,'yes');process.exit(0)},180));
   await writeFile(started,'yes');
   await new Promise(()=>{});
 }
}`)
  const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  const client = app.ctx.get('ivoraige.sidecarFactory').create({ command: process.execPath,
    args: [runner], timeoutMs: 5000 })
  fixtures.get(t).cleanups.push(() => client.close())
  const controller = new AbortController()
  const pending = client.request('parse', {}, { signal: controller.signal })
  let exists = false
  for (let tries = 0; tries < 100 && !exists; tries++) {
    exists = await readFile(started).then(() => true, () => false)
    if (!exists) await new Promise(done => setTimeout(done, 20))
  }
  assert.equal(exists, true)
  const before = Date.now()
  controller.abort()
  await assert.rejects(pending, { code: 'UPSTREAM_FAILURE' })
  assert.ok(Date.now() - before >= 150)
  assert.equal(await readFile(exited, 'utf8'), 'yes')
  await client.close()
  await app.dispose()
})

function complexPdf() {
  const text = content => ({ type: 'text', content })
  const blocks = [
    { type: 'text', content: [text('Note 1. Check both gauges.')], bbox: [0.1, 0.90, 0.8, 0.92] },
    { type: 'text', content: [text('Read '), { ...text('both'), styles: ['bold'] }, text(' at '),
      { type: 'equation_inline', content: 't_0' }], bbox: [0.1, 0.2, 0.7, 0.3] },
    { type: 'index', content: [{ type: 'index', content: [{ type: 'text',
      content: [text('2.3  North Cut ... 7')] }] }], bbox: [0.1, 0.3, 0.8, 0.4] },
    { type: 'table', content: [{ type: 'table_body',
      content: '<table><tr><td>Date</td><td>Count</td></tr><tr><td>29 Oct</td><td>007</td></tr></table>' }],
      bbox: [0.1, 0.5, 0.8, 0.6] },
  ].map((block, index) => ({ ...block, index }))
  const pages = [{ page_idx: 0, blocks }, { page_idx: 1 }]
  const views = [{ page_idx: 0, blocks: blocks.map(({ type, bbox }, i) => ({
    type, bbox, content: ['Note 1. Check both gauges.', 'Read **both** at $t_0$', 'North Cut', 'Date'][i],
  })) }, { page_idx: 1, blocks: [] }]
  const projection = { version: 3,
    pagePlan: { ocr: [0], unconfirmed: [1], deskewed: [0], rotations: [[0, 270]],
      tagged: [1], overlap: [1], scripts: [], uncertain: [], repaired: false, normalized: true },
    items: {
      '0/0': { text: 'Note 1. Check both gauges.', editable: true },
      '0/1': { text: 'Read <b1>both</b1> at <f3>', editable: true,
        markers: [['<b1>', ''], ['</b1>', ''], ['<f3>', 't_0']] },
      '0/2/0/0': { text: 'North Cut', editable: true, affixes: ['2.3  ', ' ... 7'] },
      '0/3': { grid: true, editable: true, text: '| Date | Count |\n| --- | --- |\n| 29 Oct | 007 |' },
    } }
  return { pages, views, projection }
}

test('MinerU v3 binds nested items, moves a misplaced bottom note, and checks both views of a blank leaf', () => {
  const read = ({ pages, views, projection }) => projectStructured({
    schema: 'docvortex.middle', schema_version: '2.0', pages,
  }, { pages: views }, 'bundle', [], { projectionVersion: 3, projection })
  const doc = read(complexPdf())
  assert.deepEqual(doc.units.map(u => u.locator.blockIndex), [1, 2, 3, 0])
  assert.deepEqual(doc.units.map(u => u.order), [0, 1, 2, 3])
  assert.deepEqual(doc.units[1].locator.itemPath, [0, 0])
  assert.equal(doc.units[2].locator.grid, true)
  assert.equal(doc.sourceBinding.projectionVersion, 3)
  for (const alter of [
    x => x.views[1].blocks.push(x.views[0].blocks[0]),
    x => { x.pages[1].blocks = null },
    x => { x.pages[1].page_idx = 2; x.views[1].page_idx = 2 },
    x => delete x.projection.items['0/1'],
    x => { x.projection.items['0/1'].markers.pop() },
    x => { x.projection.items['0/3'].grid = false },
    x => { x.projection.items['0/2/0/0'].affixes = ['missing'] },
    x => { x.projection.items['0/4'] = x.projection.items['0/0'] },
  ]) {
    const data = complexPdf()
    alter(data)
    assert.throws(() => read(data), { code: 'UPSTREAM_FAILURE' })
  }
})

test('MinerU v3 validates editable spans and table cells before persistence and replays a frozen draft without a model', async t => {
  const dir = await fixture(t)
  const rich = complexPdf()
  const runner = await fakeRunner(dir, { rich })
  const store = join(dir, 'db.sqlite')
  const app = await createFixtureApp(t, { store })
  const config = { directory: join(dir, 'mineru-data'), command: process.execPath, runner, ocrTier: 'basic' }
  await app.ctx.plugin(MinerUSource, config)
  const admission = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', sourceId: 'rich' })
  const imported = await app.tasks.wait(admission.taskId)
  assert.equal(imported.state, 'succeeded', imported.error?.message)
  const { id } = imported.result.document
  const binding = app.records.record(id).sourceBinding
  assert.deepEqual(binding.pagePlan, rich.projection.pagePlan)
  assert.equal(binding.parseOptions.ocrTier, 'basic')
  assert.equal(binding.parseOptions.preparation, 'pages-v3')
  assert.deepEqual(binding.parseOptions.tagged, [1])
  assert.deepEqual(binding.parseOptions.overlap, [1])
  const notes = app.records.getDocument(id).warnings.join(' ')
  assert.match(notes, /adjusted page orientation: 1/)
  assert.match(notes, /adjusted tagged figures or columns: 2/)
  assert.match(notes, /detected possible overlapping columns: 2/)
  assert.match(notes, /straightened scanned text, check page edges: 1/)
  assert.match(notes, /kept an image with possible text, check these pages: 2/)
  assert.match(notes, /no translatable text on pages: 2/)
  assert.match(notes, /repaired PDF structure/)
  const targetLang = 'zh-CN'
  const [body, item, table, note] = app.records.listUnits(id, { targetLang })
  const valid = '| 日期 | 数量 |\n| --- | --- |\n| 10月29日 | 007 |'
  const save = (unit, text) => app.records.writeRevision(unit.id, { targetLang, baseRevisionId: null, text })
  for (const value of ['缺少标记', '<f3><b1>两处</b1>', '<b1>  </b1><f3>', '<b1>两处</b1><f3><f4>']) {
    await assert.rejects(save(body, value), { code: 'PRECONDITION_FAILED' })
  }
  for (const value of [valid.replace('007', '7'), valid.replace('29', '28'), valid.replace('10月', '11月'),
    valid.replace('数量', ''), valid.replace('---', '--'), valid.replace('日期', '日期 | 年'), valid + 'trailing',
    valid.replace('日期', '日期\u2028年')]) {
    await assert.rejects(save(table, value), { code: 'PRECONDITION_FAILED' })
  }
  assert.ok(app.records.listUnits(id, { targetLang }).every(unit => !unit.draftRevisionId))
  await save(body, '读取<b1>两处</b1>，时间为 <f3>。')
  await save(item, '北汊')
  await save(table, valid)
  await save(note, '注 1. 核对两处水位计。')
  const result = await app.tasks.exportDocument(id, {
    targetLang, contentMode: 'current-translation', outputs: ['pdf', 'md', 'json'].map(format => ({ format })),
  })
  const task = await app.tasks.wait(result.taskId)
  assert.equal(task.state, 'succeeded', task.error?.message)
  assert.equal(task.stats.llmCalls, 0)
  assert.deepEqual(task.artifacts.find(a => a.format === 'pdf').warnings, ['pdf_layout_scaled: 1–2'])
  const output = format => readFile(task.artifacts.find(a => a.format === format).path, 'utf8')
  const markdown = await output('md')
  assert.match(markdown, /读取两处，时间为 t_0。/)
  assert.match(markdown, /2\.3  北汊 \.\.\. 7/)
  assert.match(markdown, /10月29日 \| 007/)
  assert.doesNotMatch(markdown, /<b1>|<f3>/)
  const previous = await output('pdf')
  assert.match(previous, /<b1>两处<\/b1>/)
  await app.dispose()
  const reopened = await createFixtureApp(t, { store })
  await reopened.ctx.plugin(MinerUSource, config)
  await reopened.records.writeRevision(item.id, { targetLang, text: '另一处',
    baseRevisionId: reopened.records.listUnits(id, { targetLang })[item.order].draftRevisionId })
  const replay = await reopened.exporter.exportDocument(id, {
    snapshotId: result.snapshotId, targetLang, contentMode: 'current-translation', outputs: [{ format: 'pdf' }],
  })
  assert.equal(await readFile(replay.artifacts[0].path, 'utf8'), previous)
  await writeFile(join(binding.bundlePath, 'projection.json'), '{}')
  await assert.rejects(reopened.exporter.exportDocument(id, {
    targetLang, contentMode: 'current-translation', outputs: [{ format: 'pdf' }],
  }), { code: 'PRECONDITION_FAILED' })
})

const grid = rows => [rows[0], rows[0].map(() => '---'), ...rows.slice(1)]
  .map(row => '| ' + row.join(' | ') + ' |').join('\n')

async function gridFixture(t, rich) {
  const dir = await fixture(t)
  if (!rich) {
    rich = complexPdf()
    const rows = [['Date', 'Count', 'Level', 'Status'], ['6 February 2026', '007', '1.460 m', 'Clear'],
      ['29 Oct', '008', '2.750 m', 'Check']]
    rich.pages[0].blocks[3].content[0].content = '<table>' +
      rows.map(row => '<tr>' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('') + '</table>'
    rich.projection.items['0/3'].text = grid(rows)
  }
  const store = join(dir, 'db.sqlite')
  const config = { directory: join(dir, 'mineru-data'), command: process.execPath,
    runner: await fakeRunner(dir, { rich }), ocrTier: 'basic' }
  async function open() {
    const app = await createFixtureApp(t, { store })
    await app.ctx.plugin(MinerUSource, config)
    return app
  }
  const app = await open()
  const calls = []
  let answer
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    translate({ basis: { sourceText } }) {
      if (!sourceText.includes('| ---')) return { text: '译' + sourceText }
      calls.push(sourceText)
      return { text: answer }
    }
  }
  await app.ctx.plugin(Model)
  const { id: projectId } = await app.records.createProject('Tables')
  const imported = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
    contentBase64: pdf.toString('base64'), language: 'en', projectId })
  const { id: docId } = (await app.tasks.wait(imported.taskId)).result.document
  const targetLang = 'zh-CN'
  const table = app.records.listUnits(docId, { targetLang }).find(unit => unit.locator.grid)
  const translated = grid([['日期', '数量', '水位', '状态'], ['2026-02-06', '007', '1.460 m', '正常'],
    ['10月29日', '008', '2.750 m', '核对']])
  const run = async (text, options = { mode: 'careful', fillMissing: true }) => {
    answer = text
    const { taskId } = await app.operations.invoke('translate', { docId, targetLang, ...options })
    const task = await app.tasks.wait(taskId)
    assert.equal(task.state, 'succeeded', task.error?.message)
    return task
  }
  const read = async (owner = app) => (await owner.operations.invoke('listUnits', {
    docId, targetLang, view: 'current',
  })).items.find(item => item.unit.id === table.id)
  return { app, open, calls, docId, targetLang, table, run, read, translated }
}

function continuedPdf() {
  const header = ['Code', 'Level', 'Notes']
  const grids = [
    [header, ['100', '1.20', 'Clear'], ['101', '', 'Wait until']],
    [header, ['', '1.21', 'the tide turns.'], ['102', '1.22', 'Checked'], ['103', '1.23', 'Keep the']],
    [header, ['', '', 'door closed.'], ['104', '1.24', 'Ready']],
  ]
  const pages = grids.map((rows, page_idx) => ({ page_idx, blocks: [{
    type: 'table', index: 0, bbox: [.1, .1, .9, .9], continues_prev: page_idx !== 0,
    content: [{ type: 'table_body', content: '<table>' +
      rows.map(row => '<tr>' + row.map(s => '<td>' + s + '</td>').join('') + '</tr>').join('') + '</table>' }],
  }] }))
  const views = pages.map(({ page_idx, blocks: [{ type, bbox }] }) =>
    ({ page_idx, blocks: [{ type, bbox, content: 'Table' }] }))
  return { pages, views, projection: { version: 4,
    pagePlan: { ocr: [], rotations: [], normalized: false, repaired: false },
    items: Object.fromEntries(grids.map((rows, i) => [i + '/0', { grid: true, editable: true, text: grid(rows) }])),
    tableJoins: [
      { from: '0/0', to: '1/0', headers: 1, headerSpans: [], cells: ['101', '1.21', 'Wait until the tide turns.'] },
      { from: '1/0', to: '2/0', headers: 1, headerSpans: [], cells: ['103', '1.23', 'Keep the door closed.'] },
    ],
  } }
}

test('MinerU review follows physical pages and never exposes storage paths or trusts changed resources', async t => {
  const { app, docId, targetLang, table, calls } = await gridFixture(t, continuedPdf())
  const { projectId } = app.records.getDocument(docId)
  const ref = { docId, projectId }
  const report = await app.operations.invoke('checkDocument', { ...ref, targetLang })
  assert.equal(report.pageCount, 3)
  assert.equal(report.canInspect, true)
  const [issue] = report.items
  assert.equal(issue.unitId, table.id)
  assert.deepEqual(issue.region, [.1, .1, .9, .9])
  assert.deepEqual(issue.more.map(({ page }) => page), [2, 3])
  const inspect = (page, region) => app.operations.invoke('inspectSourcePage', { ...ref, page, region })
  assert.deepEqual(Object.keys(await inspect(1)).sort(), ['apiVersion', 'height', 'png', 'width'])
  assert.equal((await inspect(3, issue.region)).text, '42')
  await assert.rejects(inspect(2), { code: 'UPSTREAM_FAILURE' })
  await writeFile(app.records.record(docId).sourceBinding.sourcePath, 'modified test copy')
  await assert.rejects(inspect(1), { code: 'PRECONDITION_FAILED' })
  assert.deepEqual(calls, [])
})

test('MinerU v4 requires a chain of matching physical tables and lossless row joins', () => {
  const read = ({ pages, views, projection }) => projectStructured({
    schema: 'docvortex.middle', schema_version: '2.0', pages,
  }, { pages: views }, 'bundle', [], { projectionVersion: projection.version, projection })
  const doc = read(continuedPdf())
  assert.equal(doc.units.length, 1)
  const [unit] = doc.units
  assert.deepEqual(unit.locator.continuations.map(({ pageIndex, headers, row, carried }) =>
    [pageIndex, headers, row, carried]), [[1, 1, 3, [1]], [2, 1, 5, []]])
  assert.deepEqual(unit.locator.continuations[0].splits, [{ column: 2, left: 10, right: 15 }])
  assert.equal(unit.sourceText, grid([['Code', 'Level', 'Notes'], ['100', '1.20', 'Clear'],
    ['101', '1.21', 'Wait until the tide turns.'], ['102', '1.22', 'Checked'],
    ['103', '1.23', 'Keep the door closed.'], ['104', '1.24', 'Ready']]))
  for (const alter of [
    x => { x.projection.version = 3 },
    x => delete x.projection.tableJoins,
    x => { x.projection.tableJoins = [] },
    x => x.projection.tableJoins.reverse(),
    x => { x.projection.tableJoins[1] = x.projection.tableJoins[0] },
    x => { x.projection.tableJoins[0].to = '2/0' },
    x => { x.projection.tableJoins[1].headers = 2 },
    x => { x.projection.tableJoins[0].headerSpans = [[0, 0, 1, 2]] },
    x => { x.projection.tableJoins[0].headerSpans = [[0, 0, 2, 1]] },
    x => { x.projection.tableJoins[0].headerSpans = [[0, 0, 1, -1]] },
    x => { x.projection.tableJoins[0].cells[0] = '099' },
    x => { x.projection.tableJoins[0].cells[1] = null },
    x => { x.projection.tableJoins[0].cells[2] = 'Wait' },
    x => { x.projection.items['1/0'].text = x.projection.items['1/0'].text.replace('Code', 'Name') },
    x => { x.projection.items['2/0'].text = x.projection.items['2/0'].text.replace('|  |', '| 103 |') },
    x => delete x.pages[1].blocks[0].continues_prev,
  ]) {
    const bad = continuedPdf()
    alter(bad)
    assert.throws(() => read(bad), { code: 'UPSTREAM_FAILURE' })
  }
  const separate = continuedPdf()
  separate.projection.version = 3
  delete separate.projection.tableJoins
  assert.equal(read(separate).units.length, 3)
})

test('MinerU v4 edits one table, reports physical cells, and replays all three pages from one revision', async t => {
  const { app, open, calls, docId, targetLang, table, run, read } = await gridFixture(t, continuedPdf())
  const binding = app.records.record(docId).sourceBinding
  assert.equal(binding.projectionVersion, 4)
  assert.equal(binding.parseOptions.tableProjection, 4)
  const translated = grid([['编号', '水位', '备注'], ['100', '1.20', '晴'],
    ['101', '1.21', '等待潮汐转向，随后复查。'], ['102', '1.22', '已检查'],
    ['103', '1.23', 'Keep doors shut.'], ['104', '1.24', '准备就绪']])
  const wrong = translated.replace('1.21', '1.210').replace('1.24', '1.240')
  const task = await run(wrong)
  assert.deepEqual(calls, [table.sourceText])
  assert.deepEqual(task.warnings, ['Segment 1: Table cells kept the original text: P2R2C2, P3R3C2'])
  const draft = await read()
  assert.equal(draft.text, translated)
  const put = text => app.records.writeRevision(table.id, { text, targetLang, baseRevisionId: draft.decision.revisionId })
  await assert.rejects(put(translated.replace('Keep doors shut.', 'Sealed')), {
    code: 'PRECONDITION_FAILED', message: /split table cell/,
  })
  await assert.rejects(put(translated.replace('Keep doors shut.', '重置')), {
    code: 'PRECONDITION_FAILED', message: /split table cell/,
  })
  for (const invalid of [wrong,
    translated.replace('Keep doors shut.', 'airtight-seal'), translated.replace('Keep doors shut.', '关'),
    translated.replace('Keep doors shut.', '锁住 2 次'), translated.replace('备注', '')]) {
    await assert.rejects(put(invalid), { code: 'PRECONDITION_FAILED' })
  }
  const options = { contentMode: 'current-translation', targetLang, outputs: ['pdf', 'md', 'json'].map(format => ({ format })) }
  const { taskId, snapshotId } = await app.tasks.exportDocument(docId, options)
  const result = await app.tasks.wait(taskId)
  assert.equal(result.state, 'succeeded', result.error?.message)
  assert.equal(result.stats.llmCalls, 0)
  const readOutput = (task, format) => readFile(task.artifacts.find(a => a.format === format).path, 'utf8')
  const pdfText = await readOutput(result, 'pdf')
  assert.equal(pdfText.split('| 编号 | 水位 | 备注 |').length - 1, 3)
  assert.match(pdfText, /101 \|  \| 等待潮汐转向， \|/)
  assert.match(pdfText, /\|  \| 1\.21 \| 随后复查。 \|/)
  assert.match(pdfText, /103 \| 1\.23 \| Keep \|/)
  assert.match(pdfText, /\|  \|  \| doors shut\. \|/)
  assert.equal((await readOutput(result, 'md')).split(translated).length, 2)
  assert.deepEqual(JSON.parse(await readOutput(result, 'json')).units.map(u => u.text), [translated])
  const frozen = app.records.resolveSnapshot(docId, snapshotId)
  frozen.units[0].unit.locator.continuations[0].row++
  await assert.rejects(app.outputs.adapters.get('mineru-pdf').rebuild(frozen), { code: 'PRECONDITION_FAILED' })
  await put(translated.replace('Keep doors shut.', '请关好舱门。'))
  await app.dispose()
  const reopened = await open()
  assert.equal((await read(reopened)).warning, undefined)
  const replay = await reopened.exporter.exportDocument(docId, { ...options, snapshotId })
  assert.equal(await readOutput(replay, 'pdf'), pdfText)
  assert.equal(calls.length, 1)
})

test('MinerU v4 restores an unsplittable generated word in both cells and maps repeated headings', async t => {
  const { run, read, table } = await gridFixture(t, continuedPdf())
  const task = await run(table.sourceText.replace('Notes', '').replace('Clear', '晴')
    .replace('Keep the door closed.', 'Sealed'))
  assert.deepEqual(task.warnings, [
    'Segment 1: Table cells kept the original text: P1R1C3, P2R1C3, P3R1C3, P2R4C3, P3R2C3',
  ])
  assert.equal((await read()).text, table.sourceText.replace('Clear', '晴'))
})

test('MinerU recovers invalid cells before freezing the draft and exposes their positions', async t => {
  const { app, open, calls, docId, targetLang, table, run, read, translated } = await gridFixture(t)
  const wrong = translated.replace('007', '7').replace('1.460 m', '1.46 m').replace('2.750 m', '2.750 km')
  const task = await run(wrong)
  assert.equal(calls.length, 1)
  assert.deepEqual(task.warnings, ['Segment 3: Table cells kept the original text: R2C2, R2C3, R3C3'])
  const draft = await read()
  assert.equal(draft.text, translated)
  assert.equal(draft.decision.status, 'draft')
  assert.match(draft.warning, /R2C2, R2C3, R3C3/)
  assert.equal(app.records.listRevisions(table.id, { targetLang }).length, 1)
  assert.equal(app.records.getCurrentTranslation(docId, { targetLang }).coverage.failed, 0)
  const options = { contentMode: 'current-translation', targetLang, outputs: ['pdf', 'md', 'json'].map(format => ({ format })) }
  const { taskId, snapshotId } = await app.tasks.exportDocument(docId, options)
  const result = await app.tasks.wait(taskId)
  assert.equal(result.state, 'succeeded', result.error?.message)
  assert.equal(result.stats.llmCalls, 0)
  assert.equal(result.artifacts.length, 3)
  for (const item of result.artifacts) {
    assert.equal(item.snapshotId, snapshotId)
    const file = await readFile(item.path, 'utf8')
    assert.match(file, /2026-02-06 \| 007 \| 1\.460 m \| 正常/)
    assert.match(file, /10月29日 \| 008 \| 2\.750 m \| 核对/)
    assert.doesNotMatch(file, /2\.750 km/)
  }
  await app.dispose()
  const reopened = await open()
  assert.equal((await read(reopened)).warning, draft.warning)
  const put = text => reopened.records.writeRevision(table.id, { targetLang, text, baseRevisionId: draft.decision.revisionId })
  for (const text of [wrong, translated.replace('2026-02-06', '02/06/2026'),
    translated.replace('2026-02-06', '2026-06-02'), translated.replace('2026-02-06', '2026-02/06')]) {
    await assert.rejects(put(text), { code: 'PRECONDITION_FAILED' })
  }
  await put(translated.replace('正常', '已检查'))
  assert.equal((await read(reopened)).warning, undefined)
  const replay = await reopened.exporter.exportDocument(docId, { ...options, snapshotId })
  assert.match(await readFile(replay.artifacts.find(item => item.format === 'pdf').path, 'utf8'), /正常/)
  assert.equal(calls.length, 1)
})

test('MinerU retains unsafe grids, rejects shifted values and preserves unambiguous dates', async t => {
  const { app, calls, docId, targetLang, table, run, translated } = await gridFixture(t)
  const direct = { mode: 'direct' }
  for (const invalid of [translated.replace('日期', '日期 | 年'), translated.replace('---', '--'),
    translated.replace('007', '008').replace('10月29日 | 008', '10月29日 | 007'),
    translated.replace('2026-02-06', '10月29日').replace('10月29日 | 008', '2026年2月6日 | 008'),
    translated.replace('日期 | 数量', 'Count | Date'),
    translated.replace('正常', '<f1>正常'), translated.split('\n').slice(0, -1).join('\n')]) {
    const offset = calls.length
    const task = await run(invalid, direct)
    assert.equal(calls.length - offset, 2)
    const row = app.records.getDirectTranslation(docId, task.id).items.find(item => item.unit.id === table.id)
    assert.equal(row.decision.reason, 'placeholder-mismatch')
    assert.equal(row.text, table.sourceText)
  }
  const task = await run(translated.replace('2026-02-06', '2026-06-02'), direct)
  const row = app.records.getDirectTranslation(docId, task.id).items.find(item => item.unit.id === table.id)
  assert.equal(row.text, translated.replace('2026-02-06', '6 February 2026'))
  assert.equal(row.warning, 'Table cells kept the original text: R2C1')
  const good = await run(translated)
  assert.equal(good.warnings, undefined)
  assert.equal(app.records.getCurrentTranslation(docId, { targetLang }).items[table.order].text, translated)
})

test('MinerU v3 rejects inconsistent or invalid page plans before saving a document', async t => {
  const dir = await fixture(t)
  const mismatch = complexPdf()
  mismatch.plan = { ...mismatch.projection.pagePlan, normalized: false }
  const invalid = [{ ocr: [2] }, { deskewed: [0, 0] }, { deskewed: [1] }, { tagged: [0] }].map(change => {
    const sample = complexPdf()
    Object.assign(sample.projection.pagePlan, change)
    return sample
  })
  const samples = [mismatch, ...invalid]
  const runner = await fakeRunner(dir, { rich: samples })
  const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
  await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), command: process.execPath, runner })
  let logged
  t.mock.method(console, 'error', (...parts) => { logged += parts.join(' ') })
  for (const sample of samples) {
    logged = ''
    const ticket = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
      contentBase64: pdf.toString('base64'), language: 'en' })
    const task = await app.tasks.wait(ticket.taskId)
    assert.equal(task.state, 'failed')
    assert.equal(task.error.stage, 'import')
    assert.match(logged, sample === mismatch ? /does not match/ : /invalid page plan/)
  }
  assert.deepEqual(await readdir(join(dir, 'mineru-data', 'work')), [])
  assert.deepEqual(app.records.listDocuments(), [])
})

test('MinerU page confidence, range merging and editable projection work without model weights', t => {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const probe = spawnSync(python, ['--version'])
  if (probe.error || probe.status !== 0) return t.skip('Python is unavailable')
  const script = fileURLToPath(new URL('./mineru-pdf-guards.py', import.meta.url))
  const result = spawnSync(python, ['-B', script], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

function layoutPdf() {
  const a = 'Please read the field guide and verify that'
  const b = 'the mark is visible again before recording.'
  const image = { type: 'image', index: 0, bbox: [.1, .1, .9, .4], content: [{
    type: 'image_body', image_path: 'images/page_0_image_1.png', bbox: [.1, .1, .9, .4],
  }] }
  const prose = (index, text, y) => ({ type: 'text', index, bbox: [.1, y, .9, y + .1],
    content: [{ type: 'text', content: text }] })
  const table = { type: 'table', index: 1, bbox: [.1, .3, .9, .5],
    content: [{ type: 'table_body', content: '<table><tr><td>Site</td><td>Days</td></tr>' +
      '<tr><td rowspan="2">Coast</td><td>42</td></tr><tr><td>38</td></tr></table>' }] }
  const pages = [{ page_idx: 0, blocks: [image, prose(1, a, .8)] }, { page_idx: 1, blocks: [prose(0, b, .05), table] }]
  const views = pages.map(({ page_idx, blocks }) => ({ page_idx,
    blocks: blocks.map(({ type, bbox, content }) => ({ type, bbox, content: type === 'text' ? content[0].content : '' })) }))
  const projection = { version: 5, tableJoins: [], textJoins: [{ from: '0/1', to: '1/0' }],
    figureLabels: { '0/0/0': [{ text: 'Level 5%', box: [.25, .25, .75, .5], fill: [240, 250, 241] }] },
    pagePlan: { ocr: [1], rotations: [], deskewed: [], scripts: [], uncertain: [], repaired: false,
      normalized: false, recoveredTables: [1] },
    items: {
      '0/1': { text: a, editable: true }, '1/0': { text: b, editable: true },
      '1/1': { grid: true, editable: true, layout: { headers: 1, spans: [[1, 0, 2, 1]] },
        text: grid([['Site', 'Days'], ['Coast', '42'], ['', '38']]) },
    } }
  return { pages, views, projection }
}

test('MinerU v5 keeps native equations out of translation and binds image-only fallbacks', async t => {
  for (const image of [false, true]) {
    const rich = layoutPdf()
    rich.projection.textJoins = []
    const asset = 'images/page_0_image_1.png'
    const block = { type: 'equation', index: 2, bbox: [.2, .48, .5, .55],
      content: image ? '' : 'P^{7}=r^{3}' }
    rich.pages[0].blocks.push({ ...block, image_path: asset })
    rich.views[0].blocks.push({ ...block, image_source: asset })
    rich.projection.pagePlan.nativeFormulas = [[0, 2]]
    const { app, docId, targetLang } = await gridFixture(t, rich)
    const { sourceBinding: binding } = app.records.record(docId)
    assert.equal(binding.parseOptions.nativeMath, binding.files.find(f => f.path === 'middle_json.json').sha256)
    const notes = app.records.getDocument(docId).warnings.join(' ')
    assert.match(notes, image ? /without a reliable transcription: 1/ : /check exponents: 1/)
    const formula = app.records.listUnits(docId, { targetLang }).find(u => u.kind === 'formula')
    assert.equal(formula.translatable, false)
    assert.equal(formula.sourceText, image ? '[equation]' : block.content)
  }
})

test('MinerU rejects misplaced native math notices and missing source crops before import', async t => {
  for (const position of [1, [0, -1], [1, 0], [0, 1], [0, 2]]) {
    const dir = await fixture(t)
    const rich = layoutPdf()
    rich.projection.textJoins = []
    const block = { type: 'equation', bbox: [.2, .48, .5, .55], content: '' }
    rich.pages[0].blocks.push({ ...block, image_path: 'images/missing.png' })
    rich.views[0].blocks.push({ ...block, image_source: 'images/missing.png' })
    rich.projection.pagePlan.nativeFormulas = [position]
    const runner = await fakeRunner(dir, { rich })
    const app = await createFixtureApp(t, { store: join(dir, 'db.sqlite') })
    await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru-data'), command: process.execPath, runner })
    const ticket = await app.operations.invoke('importDocument', { format: 'pdf', adapterId: 'mineru',
      contentBase64: pdf.toString('base64'), language: 'en' })
    assert.equal((await app.tasks.wait(ticket.taskId)).state, 'failed')
    assert.deepEqual(app.records.listDocuments(), [])
  }
})

test('MinerU v5 rejects orphan or overlapping image masks, shifted spans and ambiguous page joins', () => {
  const read = ({ pages, views, projection }) => projectStructured({
    schema: 'docvortex.middle', schema_version: '2.0', pages,
  }, { pages: views }, 'bundle', [], { projectionVersion: projection.version, projection })
  const { units } = read(layoutPdf())
  assert.deepEqual(units.map(u => u.order), [0, 1, 2, 3])
  assert.equal(units[1].locator.part, 'label')
  assert.deepEqual(units[1].locator.childBbox.map(x => x.toFixed(3)), ['0.300', '0.175', '0.700', '0.250'])
  assert.equal(units[2].locator.nextPage.blockIndex, 0)
  assert.match(units[2].sourceText, /that<f0>the mark/)
  assert.deepEqual(units[3].locator.gridLayout, { headers: 1, spans: [[1, 0, 2, 1]] })
  for (const alter of [
    p => { p.version = 4 },
    p => { delete p.figureLabels },
    p => { p.figureLabels['1/0/0'] = p.figureLabels['0/0/0'] },
    p => { p.figureLabels['0/0/0'].push(p.figureLabels['0/0/0'][0]) },
    p => { p.figureLabels['0/0/0'][0].box[0] = -1 },
    p => { p.figureLabels['0/0/0'][0].fill[1] = 0 },
    p => { p.figureLabels['0/0/0'][0].text = '<f0>' },
    p => { p.items['1/1'].layout.spans[0][1] = 1 },
    p => { p.items['1/1'].layout.headers = 2 },
    p => { p.textJoins.push(p.textJoins[0]) },
    p => { p.textJoins[0].to = '1/1' },
    p => { p.textJoins[0] = { from: '1/0', to: '0/1' } },
  ]) {
    const bad = layoutPdf()
    alter(bad.projection)
    assert.throws(() => read(bad), { code: 'UPSTREAM_FAILURE' })
  }
})

test('MinerU v5 checks edits and renders one prose revision back to two pages', async t => {
  const { app, docId, targetLang, table, run } = await gridFixture(t, layoutPdf())
  const header = app.records.record(docId).sourceBinding
  assert.equal(header.parseOptions.layoutProjection, 5)
  await run(table.sourceText.replace('Site', '地区').replace('Days', '日数').replace('Coast', '海岸'))
  const units = app.records.listUnits(docId, { targetLang })
  const edit = (u, text) => app.records.writeRevision(u.id, { targetLang, text, baseRevisionId: u.draftRevisionId })
  for (const bad of ['水位 6%', '水位 5', '水\n位 5%', '水位 <f1> 5%'])
    await assert.rejects(edit(units[1], bad), { code: 'PRECONDITION_FAILED' })
  for (const bad of ['请检查标记', '请检查<f0>', ' <f0>标记', '请<f0>检查<f0>标记'])
    await assert.rejects(edit(units[2], bad), { code: 'PRECONDITION_FAILED' })
  await edit(units[1], '水位 5%')
  await edit(units[2], '请检查<f0>标记是否清晰。')
  const result = await app.exporter.exportDocument(docId, { contentMode: 'current-translation',
    targetLang, outputs: [{ format: 'pdf' }, { format: 'md' }] })
  const read = format => readFile(result.artifacts.find(a => a.format === format).path, 'utf8')
  assert.match(await read('pdf'), /水位 5%\|请检查\|标记是否清晰。/)
  assert.match(await read('md'), /请检查标记是否清晰。/)
})
