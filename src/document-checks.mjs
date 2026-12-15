// SPDX-License-Identifier: MIT
// Diagnostics describe the current, editable text. They never authorize an export.
import { z } from '../dist/dsh.mjs'
import { digest } from './basis.mjs'
import { KernelError } from './errors.mjs'
import { paginate } from './protocol.mjs'

const id = z.string().min(1).max(240)
const doc = { projectId: id, docId: id }
const draft = { ...doc, targetLang: id }
const rectangle = z.tuple(Array.from({ length: 4 }, () => z.number().min(0).max(1)))
  .refine(([x, y, right, bottom]) => right - x >= 0.005 && bottom - y >= 0.005)
const unit = { ...draft, unitId: id, baseRevisionId: id.nullable(), basisKey: z.string().regex(/^[a-f0-9]{64}$/) }
const value = z.record(z.string(), z.unknown())
const units = new Map(Object.entries({
  '％': '%', '百分之': '%', '千米': 'km', '公里': 'km', '米': 'm', '毫米': 'mm', '厘米': 'cm', '公分': 'cm',
  '千克': 'kg', '公斤': 'kg', '克': 'g', '千瓦': 'kW', '秒': 's', '毫秒': 'ms', '小时': 'h',
  '升': 'L', '毫升': 'mL', '摄氏度': '°C', '华氏度': '°F', '千帕': 'kPa', '帕': 'Pa', '赫兹': 'Hz',
}))
const measure = /^(?:毫米|厘米|千米|公里|公分|米|千克|公斤|克|千瓦|毫秒|秒|小时|毫升|升|摄氏度|华氏度|千帕|帕|赫兹|%|(?:mm|cm|km|m|kg|g|mg|μg|h|s|ms|mL|L|kW|W|Hz|kHz|kPa|Pa|MPa|°C|°F|V|mV|A|mol)(?![a-zA-Z]))(?:[²³]|\/(?:s|h|kg|mL|L|秒|小时))?/u
const marker = /<\/?[biuslf]\d+>/g
function commaLocale(language) {
  try {
    const parts = new Intl.NumberFormat(language, { numberingSystem: 'latn' }).formatToParts(1234567.5)
    if (parts.find(part => part.type === 'decimal')?.value !== ',') return null
    return parts.find(part => part.type === 'group')?.value ?? ''
  } catch {
    return null
  }
}
const numberPatterns = new Map()
function numberPattern(language) {
  if (numberPatterns.has(language)) return numberPatterns.get(language)
  const group = commaLocale(language)
  const usesComma = group !== null
  // In comma locales, recognize only canonical triples as grouping. A dot
  // otherwise remains an accepted decimal point, as in scientific prose.
  const localeGroup = group === '.' ? /\./ : group === '\u202f' ? /\u202f/ : group === '\u00a0' ? /\u00a0/ : null
  const grouped = localeGroup ? '(?<grouped>[1-9]\\d{0,2}(?:' + localeGroup.source + '\\d{3})+(?:,\\d+)?(?![.\\d]))|' : ''
  const numbers = usesComma
    ? new RegExp('[+-]?(?:' + grouped + '\\d+(?:,\\d+|\\.\\d+)?|[.,]\\d+)(?:[eE][+-]?\\d+)?', 'g')
    : /[+-]?(?:\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/g
  const pattern = { group, usesComma, numbers }
  if (numberPatterns.size >= 32) numberPatterns.delete(numberPatterns.keys().next().value)
  numberPatterns.set(language, pattern)
  return pattern
}
function quantities(text, language) {
  const { group, usesComma, numbers } = numberPattern(language)
  // Keep significant trailing zeroes, signs and leading zeroes. Associate each
  // unit with its own value, even if the translation reordered the clauses.
  const normalized = text.replace(marker, '').replace(/[−﹣－]/g, '-').replaceAll('％', '%')
    .replaceAll('℃', '°C').replace(/百分之\s*([+-]?\d+(?:\.\d+)?)/g, '$1%')
  const found = []
  for (const match of normalized.matchAll(numbers)) {
    const suffix = normalized.slice(match.index + match[0].length, match.index + match[0].length + 32).trimStart()
    const label = measure.exec(suffix)?.[0] ?? ''
    const canonical = label.replace(/[^/²³]+/gu, part => units.get(part) ?? part)
    const amount = match[0]
    found.push([usesComma ? (match.groups.grouped ? amount.replaceAll(group, '') : amount).replace(',', '.')
      : amount.replaceAll(',', ''), canonical])
  }
  return found
}
const bag = values => values.sort().join('\n')
function changes(source, text, sourceLang, targetLang) {
  const delta = new Map()
  for (const [input, n, language] of [[source, 1, sourceLang], [text, -1, targetLang]]) {
    for (const pair of quantities(input, language)) {
      const value = pair.join(' ').trim()
      delta.set(value, (delta.get(value) ?? 0) + n)
    }
  }
  const list = sign => [...delta].filter(([, n]) => Math.sign(n) === sign)
    .slice(0, 3).map(([value]) => value.slice(0, 60)).join(', ')
  return { source: list(1), target: list(-1) }
}
function reported(source, text, sourceLang, targetLang) {
  const issues = []
  const before = source.replace(marker, '').trim(), after = text.replace(marker, '').trim()
  if (sourceLang.split('-')[0] !== targetLang.split('-')[0] &&
      (before === after && (before.match(/\p{L}/gu)?.length ?? 0) >= 5 ||
       /^zh\b/i.test(targetLang) && /(?:[A-Za-z]{2,}[\s,;:.-]+){4}[A-Za-z]{2,}/.test(after)))
    issues.push('source-text')
  const left = quantities(source, sourceLang), right = quantities(text, targetLang)
  if (bag(left.map(([amount]) => amount)) !== bag(right.map(([amount]) => amount))) issues.push('number')
  else if (bag(left.map(pair => pair.join(' '))) !== bag(right.map(pair => pair.join(' ')))) issues.push('unit')
  const formulas = s => (s.match(/<f\d+>|\$[^$\n]{1,320}\$|[≤≥≠±=<>^]|\b\w{1,6}_[a-zA-Z0-9]+/gu) ?? []).join('|')
  if (formulas(source.replace(/<\/?[biusl]\d+>/g, '')) !== formulas(text.replace(/<\/?[biusl]\d+>/g, '')))
    issues.push('formula')
  return issues
}

function loadRecord(records, input) {
  const record = records.record(input.docId)
  if (record.document.projectId !== input.projectId) throw new KernelError('NOT_FOUND', 'Project document not found')
  return record
}
function selection(records, input) {
  const record = loadRecord(records, input)
  const { unit, draft, accepted } = records.getUnit(input.unitId, input)
  const basis = records.getBasis(input.unitId, { targetLang: input.targetLang, rejectConflicts: true })
  if (!unit.translatable || (draft?.id ?? accepted?.id ?? null) !== input.baseRevisionId || digest(basis) !== input.basisKey)
    throw new KernelError('CONFLICT', 'The segment or its context changed. Refresh the checks.')
  return { record, unit, basis }
}
const projections = new WeakMap()

function checkProjection(ctx, records, record, targetLang) {
  const { document, sourceBinding } = record
  const parser = ctx.get('ivoraige.parse')
  const adapters = parser.adapters
  const adapter = adapters.get(sourceBinding.adapterId)
  const terms = ctx.get('ivoraige.projectTerms')
  const termKey = terms && document.projectId
    ? digest(terms.freezeProject({ projectId: document.projectId }))
    : null
  // DSH returns a fresh clone on reads. Use the committed-record token instead.
  // Adapter registration and term revisions can change independently.
  const version = records.recordVersion(document.id)
  const cached = projections.get(version)
  if (cached?.targetLang === targetLang && cached.adapters === adapters && cached.adapter === adapter
      && cached.terms === terms && cached.termKey === termKey) return cached
  const source = parser.reviewSource(sourceBinding, document, record.units)
  const { items } = records.currentTranslation(record, targetLang)
  const found = new Map()
  const byId = new Map(items.map(row => [row.unit.id, row]))
  const add = ({ unitId, page, codes, ...details }) => {
    const key = unitId ? 'unit:' + unitId : 'page:' + page
    const previous = found.get(key)
    found.set(key, { ...previous, ...(unitId ? { unitId } : {}), ...(page ? { page } : {}),
      ...details, codes: [...new Set([...(previous?.codes ?? []), ...codes])] })
  }
  for (const row of items) {
    const { unit, decision } = row
    if (!unit.translatable) continue
    const codes = []
    if (row.outdated) codes.push('outdated')
    if (row.warning) codes.push('preserved')
    if (decision.type === 'missing') codes.push('missing')
    if (decision.type === 'keepOriginal' && decision.reason && decision.reason !== 'not-needed') codes.push('failed')
    if (decision.type === 'revision') codes.push(...reported(unit.sourceText, row.text, document.language, targetLang))
    if (codes.length) add({ unitId: unit.id, codes })
  }
  for (const issue of source.issues) add(issue)
  const all = [...found.values()]
  const counts = {}
  for (const row of all) for (const name of row.codes) counts[name] = (counts[name] ?? 0) + 1
  const flagged = new Map(all.filter(item => item.unitId).map(item => [item.unitId, item]))
  const projection = { targetLang, adapters, adapter, terms, termKey, source, items, byId, all, counts, flagged }
  if (version) projections.set(version, projection)
  return projection
}

export function documentChecks(ctx, input) {
  const records = ctx.get('ivoraige.records')
  const record = loadRecord(records, input)
  const { document } = record
  const { targetLang, category } = input
  const { source, items, byId, all, counts, flagged } = checkProjection(ctx, records, record, targetLang)
  const filtered = category === 'segments' ? items.filter(row => row.unit.translatable)
    .map(({ unit }) => flagged.get(unit.id) ?? { unitId: unit.id, codes: [] }) :
    category ? all.filter(item => item.codes.includes(category)) : all
  const page = paginate(filtered, input)
  return { ...page, total: all.length, counts, pageCount: source.pageCount, canInspect: source.canInspect,
    items: page.items.map(item => {
      const row = byId.get(item.unitId)
      if (!row) return item
      const { unit, decision } = row
      const position = source.positions?.get(unit.id)
      return { ...position, ...item, order: unit.order,
        excerpt: unit.sourceText.slice(0, 220), translatable: unit.translatable,
        ...(decision.type === 'revision' ? { translation: row.text.slice(0, 350) } : {}),
        ...(item.codes.some(code => code === 'number' || code === 'unit') ?
          { values: changes(unit.sourceText, row.text, document.language, targetLang) } : {}),
        ...(unit.translatable ? { baseRevisionId: decision.revisionId ?? null,
          basisKey: digest(records.basis(record, unit, targetLang)), origin: row.origin ?? null,
          accepted: decision.status === 'accepted' } : {}) }
    }) }
}

async function suggest(ctx, input, signal) {
  const records = ctx.get('ivoraige.records')
  const { record, unit, basis } = selection(records, input)
  const model = ctx.get('ivoraige.translationModel')
  if (!model || (input.modelRef && !model.selectReference))
    throw new KernelError('COMPONENT_MISSING', 'Select a translation service first')
  const pinned = model.freezeAdmission?.({ modelRef: input.modelRef })
  if (pinned === null) throw new KernelError('COMPONENT_MISSING', 'Select a translation service first')
  signal?.throwIfAborted()
  // Optional OCR corrections are a transient proposal, never a new source
  // binding, revision, or reusable machine result.
  if (basis.effectiveTerms && !model.supportsTerms)
    throw new KernelError('PRECONDITION_FAILED', 'The selected model cannot apply project terminology')
  const sourceText = input.reading ?? basis.sourceText
  const answer = await model.translate({ basis: { ...basis, sourceText }, docId: input.docId, signal, pinned })
  signal?.throwIfAborted()
  selection(records, input)
  if (!answer?.text?.trim()) throw new KernelError('UPSTREAM_FAILURE', 'No suggested text was returned')
  records.validateTranslation(record, unit, answer.text)
  return { text: answer.text }
}

export const DocumentChecks = {
  inject: ['ivoraige.records', 'ivoraige.parse', 'ivoraige.operationCatalog', 'ivoraige.operations'],
  apply(ctx) {
    const register = (name, fields, result, handler, requires = []) => ctx.effect(() =>
      ctx.get('ivoraige.operationCatalog').register({ id: name, ownerOnly: true, cancellable: 'request',
        requires: ['ivoraige.records', 'ivoraige.parse', ...requires], inputSchema: z.object(fields).strict(),
        resultSchema: z.object(result).strict(), handler }))
    register('checkDocument', { ...draft, category: id.optional(), cursor: z.string().optional(),
      limit: z.number().int().min(1).max(100).default(25) },
    { items: z.array(value), nextCursor: z.string().nullable().optional(), total: z.number().int(),
      counts: value, pageCount: z.number().int(), canInspect: z.boolean() }, input => documentChecks(ctx, input))
    register('inspectSourcePage', { ...doc, page: z.number().int().positive(), region: rectangle.optional() },
    { png: z.string().max(8_000_000), width: z.number().int().positive(), height: z.number().int().positive(),
      text: z.string().max(32768).optional() }, (input, { signal }) => {
      const { document, sourceBinding } = loadRecord(ctx.get('ivoraige.records'), input)
      return ctx.get('ivoraige.parse').inspectSourcePage(sourceBinding, document, input, signal)
    })
    register('suggestSegmentTranslation', { ...unit, reading: z.string().trim().min(1).max(32768).optional(),
      modelRef: z.object({ connectionId: id, model: id }).strict().optional() },
    { text: z.string().min(1) }, (input, { signal }) =>
      ctx.get('ivoraige.operations').withModelAdmission(() => suggest(ctx, input, signal)), ['ivoraige.translationModel'])
    register('saveSegmentCorrection', { ...unit, text: z.string().trim().min(1) }, { revision: value },
      async input => {
        const records = ctx.get('ivoraige.records')
        selection(records, input)
        return { revision: await records.writeRevision(input.unitId, { ...input, expectedBasisKey: input.basisKey }) }
      })
  },
}
