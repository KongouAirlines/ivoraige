import assert from 'node:assert/strict'
import { test } from 'node:test'
import { freezeSample, readSession, verifyReplay } from './native/pdf-component.mjs'

test('packaged PDF smoke accepts progress but rejects missing replies, protocol errors and reverse calls', () => {
  const replies = [
    { id: 1, result: { protocolVersion: 1, capabilities: { parse: ['pdf'], rebuild: ['pdf'] } } },
    { id: 2, result: {} },
    { method: 'progress', params: { stage: 'pdf.capture', done: 1, total: 1 } },
    { id: 3, result: { doc: { format: 'pdf' } } },
    { id: 4, result: null },
  ]
  const run = entries => readSession(entries.map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\r\n'))
  assert.deepEqual(run(replies), replies[3].result)
  assert.throws(() => run(replies.slice(0, -1)))
  assert.throws(() => run(replies.with(1, { id: 2, error: { code: -32002, message: 'missing asset' } })), /missing asset/)
  assert.throws(() => run(replies.with(2, { id: 8, method: 'translate' })), /Unexpected sidecar request/)
})

test('the synthetic PDF uses its captured binding and one fixed revision, retaining passthrough units', () => {
  const doc = {
    format: 'pdf', sourceCoverage: { called: 1 },
    sourceBinding: { adapterId: 'babeldoc', engineVersion: 'sample', records: [] },
    units: [
      { order: 0, sourceText: 'The sample remained stable.', translatable: true },
      { order: 1, sourceText: '', translatable: false },
    ],
  }
  const { binding, frozen } = freezeSample(doc, 'input.pdf', 'sample')
  assert.deepEqual(binding.sourceBinding, { ...doc.sourceBinding, sourcePath: 'input.pdf' })
  assert.deepEqual(frozen.units.map(item => [item.decision.type, item.text]),
    [['revision', '样本保持稳定。'], ['keepOriginal', '']])
  assert.throws(() => freezeSample(doc, 'input.pdf', 'different'))
  doc.units[0].sourceText = 'unexpected content'
  assert.throws(() => freezeSample(doc, 'input.pdf', 'sample'))
})

test('both exports need explicit zero model requests and accepted text on the correct page', () => {
  const match = { unitId: 'sample-0', page: 0, present: true }
  const evidence = { modelRequests: 0, matchedRecords: 1, adapterRequests: 1, textChecks: [match] }
  assert.equal(verifyReplay(evidence, match.unitId).textVerified, true)
  for (const change of [
    { modelRequests: 1 }, { modelRequests: null }, { modelRequests: undefined },
    { matchedRecords: 0 }, { adapterRequests: 2 }, { textChecks: [] },
    { textChecks: [{ ...match, present: false }] }, { textChecks: [{ ...match, page: 1 }] },
    { textChecks: [{ ...match, unitId: 'other' }] },
  ]) {
    assert.throws(() => verifyReplay({ ...evidence, ...change }, match.unitId))
  }
})
