// Copy this file alone into an offline Windows Sandbox with Node and the
// extracted component and assets archives. No application or Python install.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const source = 'The sample remained stable.'
const translation = '样本保持稳定。'

// The single Helvetica line used by scripts/smoke-distribution.mjs.
export function makePdf() {
  const stream = `BT /F1 18 Tf 72 720 Td (${source}) Tj ET\n`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f ']
  for (const object of objects) {
    const id = offsets.length
    offsets.push(`${String(Buffer.byteLength(pdf)).padStart(10, '0')} 00000 n `)
    pdf += `${id} 0 obj\n${object}\nendobj\n`
  }
  const start = Buffer.byteLength(pdf)
  return pdf + `xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n` +
    `<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
}

// A successful batch has four replies and only progress notifications.
// In particular a reverse RPC to a model or any other service is a failure.
export function readSession(stdout) {
  const results = []
  for (const line of stdout.trim().split(/\r?\n/)) {
    const message = JSON.parse(line)
    assert.equal(message.jsonrpc, '2.0')
    if (message.method === 'progress' && !('id' in message)) continue
    assert.ok(!('method' in message), 'Unexpected sidecar request')
    assert.equal(message.id, results.length + 1, 'Missing or out-of-order sidecar reply')
    if (message.error) throw new Error(`RPC ${message.id} failed (${message.error.code}): ${message.error.message}`)
    assert.ok('result' in message, 'Missing sidecar result')
    results.push(message.result)
  }
  assert.equal(results.length, 4)
  const [hello, configured, result, shutdown] = results
  assert.equal(hello.protocolVersion, 1)
  assert.ok(hello.capabilities.parse.includes('pdf') && hello.capabilities.rebuild.includes('pdf'))
  assert.deepEqual(configured, {})
  assert.equal(shutdown, null)
  return result
}

function session(executable, assets, home, method, params) {
  mkdirSync(home)
  const system = process.env.SystemRoot ?? 'C:\\Windows'
  const requests = [
    ['handshake', { protocolVersion: 1 }],
    ['configure', { modelDirs: { babeldoc: assets }, options: { workDir: home } }],
    [method, params],
    ['shutdown', {}],
  ]
  const input = requests.map(([method, params], index) =>
    JSON.stringify({ jsonrpc: '2.0', id: index + 1, method, params }) + '\n').join('')
  const child = spawnSync(executable, [], {
    input, encoding: 'utf8', cwd: home, windowsHide: true, timeout: 300_000, maxBuffer: 8 * 1024 * 1024,
    env: {
      SystemRoot: system, WINDIR: system, PATH: join(system, 'System32'), PYTHONNOUSERSITE: '1',
      USERPROFILE: home, HOME: home, TEMP: home, TMP: home,
      LOCALAPPDATA: join(home, 'AppData/Local'), APPDATA: join(home, 'AppData/Roaming'),
    },
  })
  try {
    if (child.error) throw child.error
    assert.equal(child.status, 0, `Sidecar exited with status ${child.status}`)
    return readSession(child.stdout)
  } catch (error) {
    if (child.stderr) process.stderr.write(child.stderr.slice(-4096))
    throw error
  }
}

export function freezeSample(doc, sourcePath, version) {
  assert.equal(doc.format, 'pdf')
  assert.equal(doc.sourceBinding.adapterId, 'babeldoc')
  assert.equal(doc.sourceBinding.engineVersion, version)
  assert.equal(doc.sourceCoverage.called, 1)
  const callbacks = doc.units.filter(item => item.translatable)
  assert.equal(callbacks.length, 1)
  assert.equal(callbacks[0].sourceText.trim(), source)
  const units = doc.units.map(({ order, sourceText, translatable }) => ({
    unit: { id: `sample-${order}`, order, sourceText },
    decision: { type: translatable ? 'revision' : 'keepOriginal' },
    text: translatable ? translation : sourceText,
  }))
  const binding = { document: { language: 'en' }, sourceBinding: { ...doc.sourceBinding, sourcePath } }
  return { binding, frozen: { ...binding, snapshot: { targetLang: 'zh' }, units } }
}

export function verifyReplay(evidence, unitId) {
  const { adapterRequests, matchedRecords, modelRequests, textChecks } = evidence
  assert.equal(modelRequests, 0, 'Expected an explicit zero model request count')
  assert.equal(adapterRequests, 1)
  assert.equal(matchedRecords, 1)
  // The engine extracts the rendered page with PyMuPDF before publishing it.
  assert.equal(textChecks.length, 1)
  assert.equal(textChecks[0].unitId, unitId)
  assert.equal(textChecks[0].page, 0)
  assert.equal(textChecks[0].present, true, 'Accepted text missing from the output page')
  return { adapterRequests, matchedRecords, modelRequests, textVerified: true }
}

function run(component, assets, work, report) {
  const manifest = JSON.parse(readFileSync(join(component, 'component.json'), 'utf8'))
  const { id, version, protocolVersion, command } = manifest
  assert.equal(id, 'babeldoc')
  assert.equal(manifest.platform, 'win32')
  assert.equal(manifest.arch, 'x64')
  assert.equal(protocolVersion, 1)
  assert.equal(command, 'babeldoc-sidecar.exe')
  assert.deepEqual(manifest.args, [])
  assert.equal(manifest.modelDirs.babeldoc, 'assets')
  report.component = { id, version, protocolVersion }
  const executable = join(component, command)
  const path = join(work, 'input.pdf')
  writeFileSync(path, makePdf())
  report.stage = 'capture'
  const { doc } = session(executable, assets, join(work, 'capture-home'), 'parse', { path, options: { language: 'en' } })
  const { binding, frozen } = freezeSample(doc, path, version)
  const unitId = frozen.units.find(item => item.decision.type === 'revision').unit.id
  report.capture = { units: doc.units.length, callbacks: doc.sourceCoverage.called, source, translation }
  const docRef = join(work, 'source.json')
  const revisionsRef = join(work, 'snapshot.json')
  writeFileSync(docRef, JSON.stringify(binding))
  writeFileSync(revisionsRef, JSON.stringify(frozen))

  // Restart with a fresh profile and no parse call. The two outputs must
  // consume the same records, but PDF serialization need not be identical.
  for (const stage of ['first', 'replay']) {
    report.stage = stage
    const out = join(work, stage + '.pdf')
    const reply = session(executable, assets, join(work, stage + '-home'), 'rebuild',
      { docRef, revisionsRef, out, format: 'pdf' })
    assert.equal(relative(out, reply.path), '')
    assert.equal(readFileSync(docRef, 'utf8'), JSON.stringify(binding), 'Source binding changed')
    assert.equal(readFileSync(revisionsRef, 'utf8'), JSON.stringify(frozen), 'Frozen revisions changed')
    const bytes = statSync(out).size
    assert.ok(bytes > 0)
    report[stage] = { ...verifyReplay(reply.evidence, unitId), bytes }
  }
  report.stage = 'done'
  report.passed = true
}

if (import.meta.main) {
  assert.equal(process.platform, 'win32', 'Requires a Windows Sandbox with networking disabled')
  assert.equal(process.arch, 'x64')
  assert.equal(process.argv.length, 5, 'Usage: node pdf-component.mjs COMPONENT ASSETS NEW_WORK_DIR')
  const [component, assets, work] = process.argv.slice(2).map(path => resolve(path))
  mkdirSync(work)
  const report = { passed: false, stage: 'component' }
  try {
    run(component, assets, work, report)
  } catch (error) {
    report.error = error.message.slice(0, 512)
    process.exitCode = 1
  }
  writeFileSync(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
}
