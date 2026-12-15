// SPDX-License-Identifier: MIT
// Opt-in: use a fresh run directory and a pinned local MinerU interpreter.
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { Service } from '../dist/dsh.mjs'
import { createApp } from '../src/app.mjs'
import { MinerUSource } from '../plugins/mineru/index.mjs'

const labels = new Map([
  ['Station', '站点'], ['Nights', '夜数'], ['Usable pairs', '有效配对'], ['Missed peaks', '漏记峰值'],
  ['Legible strips', '可读纸带'], ['North Cut', '北汊'], ['Reed Bank', '芦滩'], ['Either site', '任一站点'],
  ['Region', '地区'], ['Readings', '读数'], ['Site', '位置'], ['High', '最高'], ['Low', '最低'],
  ['Code', '代码'], ['Coast', '海岸'], ['Lake', '湖区'], ['West Jetty', '西堤'],
  ['Read gauge', '读取水尺'], ['Check level', '核对水位'], ['Save record', '保存记录'],
  ['Observer handbook', '观测手册'], ['Reading the gauge', '水尺读数'], ['Calibration', '校准'],
  ['Night shift observations', '夜班观测记录'], ['Stations and locations', '站点与位置'],
  ['Table 1. Observations from three stations', '表 1　三处站点的观测记录'],
  ['Table 2. Survey stations by region', '表 2　分区观测站'],
  ['The first two locations share one region.', '前两处站点属于同一地区。'],
  ['Counts include only complete shifts.', '只统计完整班次。'],
  ['Figure 1. Inspection workflow', '图 1　核查流程'], ['Figure 2. Records by station', '图 2　各站记录数'],
])

export function fixtureText(text) {
  if (text.includes('| ---')) return text.split('|').map(cell => labels.has(cell.trim()) ?
    ' ' + labels.get(cell.trim()) + ' ' : cell).join('|')
  if (labels.has(text)) return labels.get(text)
  if (text.startsWith('First,')) return '第一步，同时记录时间与潮位。每条完整记录都应有日期和深度。下一位读者查看图表时，第一次测量的结果仍然可见。'
  if (text.startsWith('Second,')) return '第二步，比较两张站点卡。黄卡表示观测推迟。如果日期不同，请保留两次读数，等另一班人核准日期。'
  if (text.startsWith('Third,')) return '第三步，测量入水口深度。港务长标注每次测得的深度，第二组人员核对最后一个标记，另签一份站点记录。'
  if (text.startsWith('Finally,')) return '最后，如果下方的标记消失，请在归还钥匙前给夜班留言。第二天，接班人员必须确认<f0>标记已恢复，才能记录下一次观测结果。'
  if (text.startsWith('For the first station')) return '第一个站点在正午记录 <f1>。'
  if (text.startsWith('Compare the')) return '将 <f1> 读数与对照样品中的 <f3> 进行比较。'
  if (text.startsWith('The reference')) return '每个区段的参考值为 5.0 <f1>。'
  throw new Error('Unexpected sample segment')
}

export async function sample(app, path, calls) {
  const targetLang = 'zh-CN'
  class Model extends Service {
    constructor(ctx) { super(ctx, 'ivoraige.translationModel') }
    async translate({ basis }) {
      calls.push(basis.sourceText)
      return { text: fixtureText(basis.sourceText), modelId: 'layout-fixture' }
    }
  }
  await app.ctx.plugin(Model)
  const { id: projectId } = await app.records.createProject('港口观测')
  const incoming = await app.operations.invoke('importDocument', { projectId, title: '港口观测手册',
    adapterId: 'mineru', format: 'pdf', language: 'en', contentBase64: (await readFile(path)).toString('base64') })
  const ready = await app.tasks.wait(incoming.taskId)
  assert.equal(ready.state, 'succeeded', ready.error?.message)
  const doc = ready.result.document
  const { taskId } = await app.operations.invoke('translate', { docId: doc.id, targetLang, mode: 'careful', fillMissing: true })
  const task = await app.tasks.wait(taskId)
  assert.equal(task.state, 'succeeded', task.error?.message)
  const rows = app.records.getCurrentTranslation(doc.id, { targetLang })
  assert.equal(rows.coverage.failed, 0)
  const tables = rows.items.filter(row => row.unit.locator.grid)
  assert.equal(tables.length, 2)
  assert.match(tables[0].text, /芦滩 \| 42 \| 38 \| 6 \| 36/)
  assert.deepEqual(tables[1].unit.locator.gridLayout.spans, [[0, 2, 1, 2], [2, 0, 2, 1]])
  assert.deepEqual(rows.items.filter(row => row.unit.locator.part === 'label').map(row => row.text),
    ['读取水尺', '核对水位', '保存记录', '北汊', '芦滩', '西堤'])
  assert.equal(calls.filter(s => s.includes('verify that<f0>the mark')).length, 1)
  assert.ok(calls.includes('For the first station, <f1> is recorded at noon.'))
  return doc
}

async function main() {
  const [python, destination] = process.argv.slice(2)
  if (!python || !destination) throw new Error('Usage: node scripts/mineru-layout-live.mjs PYTHON FRESH_DIR')
  const dir = resolve(destination)
  await mkdir(dir)
  const path = join(dir, 'layout.pdf')
  const made = spawnSync(python, ['-B', join(import.meta.dirname, 'mineru-layout-samples.py'), path], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const open = async () => {
    const app = await createApp({ store: join(dir, 'records.sqlite'), exportDir: join(dir, 'exports') })
    await app.ctx.plugin(MinerUSource, { directory: join(dir, 'mineru'), command: python,
      tier: 'flash', ocrMode: 'auto', ocrTier: 'basic', timeoutMs: 600000 })
    return app
  }
  let app = await open()
  try {
    const calls = []
    const doc = await sample(app, path, calls)
    const options = { targetLang: 'zh-CN', docId: doc.id, contentMode: 'current-translation',
      outputs: [{ format: 'pdf' }, { format: 'md' }, { format: 'json' }] }
    const before = calls.length
    for (const stage of ['translated', 'replay']) {
      const { taskId, snapshotId } = await app.operations.invoke('exportDocument', options)
      const task = await app.tasks.wait(taskId)
      assert.equal(task.state, 'succeeded', task.error?.message)
      assert.equal(task.stats.llmCalls, 0)
      assert.equal(calls.length, before)
      options.snapshotId ??= snapshotId
      for (const entry of task.artifacts) {
        assert.equal(entry.snapshotId, options.snapshotId)
        const data = await readFile(entry.path)
        await writeFile(join(dir, stage + '.' + entry.format), data)
        if (entry.format === 'pdf') {
          const checked = spawnSync(python, ['-B', join(import.meta.dirname, 'mineru-layout-samples.py'),
            '--check', entry.path], { encoding: 'utf8' })
          assert.equal(checked.status, 0, checked.stderr)
        } else {
          for (const s of ['核对水位', '确认标记已恢复', 'x₁₂ = y² + z₃', 'H₂O', 'm²']) assert.ok(data.toString().includes(s), s)
        }
        console.log(stage, entry.format, data.length, entry.warnings)
      }
      if (stage === 'translated') {
        await app.dispose()
        app = await open()
      }
    }
    console.log('Translation calls', calls.length, 'export calls 0')
  } finally { await app.dispose() }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main()
