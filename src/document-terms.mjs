// SPDX-License-Identifier: MIT
// The scan proposes source forms and shows evidence from the current draft.
// A translation is never inferred, confirmed or persisted by the scan.
import { digest } from './basis.mjs'
import { canSetContext, documentSections, termChanges } from './document-context.mjs'
import { KernelError } from './errors.mjs'

const keyOf = text => text.normalize('NFC').toLowerCase()
const words = new Set(('a an the and or from at into where as for in by if to of on out over under with but after before ' +
  'when while that this these those only first second third last next no any some other it its his her their our your ' +
  'he she they we you there here was were is are be been has have had can could would should may must will shall ' +
  'did does do not then each every one two three all so which about also more than what who why how new ' +
  'chapter part figure table section page appendix note').split(' '))
const place = /\b(?:bank|bay|bridge|brook|cape|city|coast|creek|cut|county|dock|fall[s]?|harbou?r|hill|island|lake|mount|park|pier|port|river|road|sea|spring|station|street|town|valley|village|wharf|jetty)\b|[市县省镇河江海湖港村山岛湾区]$/iu
const quote = /[“「『《"]([^”」』》"\n]{2,64})[”」』》"]/gu
const latin = /\p{Script=Latin}[\p{Script=Latin}\p{M}'’-]*/gu
const upper = /^\p{Lu}/u

function forms(text, add) {
  for (const [, form] of text.matchAll(quote)) add(form, 'phrase')
  // Restrict unquoted Chinese candidates to short subjects with speech or
  // action verbs, and explicit place suffixes. Arbitrary n-grams are noisy.
  for (const [, form] of text.matchAll(/(?:^|[，。！？“”\s])([\p{Script=Han}]{2,3}?)(?=说道|说[：，。]|问道|问[：，。]|答道|写道|站在|来到|走向|抵达|回到|发现|检查)/gu))
    add(form, place.test(form) ? 'place' : 'name')
  for (const [, form] of text.matchAll(/(?:^|抵达|[，。“”\s在至向到从])((?:(?![在至向到从的与和]|抵达)\p{Script=Han}){1,6}[市县镇湾村港岛])(?=[，。！？：”\s的里]|$)/gu))
    add(form, 'place')
  let group = [], prev, end = 0
  const finish = () => {
    if (!group.length) return
    const form = group.join(' ')
    add(form, place.test(form) ? 'place' : /^[A-Z-]{2,}$/.test(form) ? 'phrase' : 'name')
    group = []
  }
  for (const match of text.matchAll(latin)) {
    const value = match[0].replace(/[’']s$/u, '')
    const lower = keyOf(value)
    const contiguous = /^\s+$/u.test(text.slice(end, match.index))
    const eligible = value.length > 1 && value.length <= 45 && !words.has(lower)
    if (!contiguous || !eligible || !upper.test(value) || group.length === 4) finish()
    if (eligible && upper.test(value)) group.push(value)
    if (eligible && !upper.test(value)) {
      if (prev && contiguous) add(prev + ' ' + value, 'phrase', 3)
      if (value.length >= 8) add(value, 'phrase', 4)
    }
    prev = eligible && !upper.test(value) ? value : null
    end = match.index + match[0].length
  }
  finish()
}

// Keep only short, directly observable target spans. Unaligned prose is
// evidence for inspection, never a vote for a made-up majority translation.
function wording(source, form, translation) {
  if (!translation || translation.length > 12000) return
  const value = translation.trim()
  const sentence = source.trim()
  if (value.length <= 60 && keyOf(sentence) === keyOf(form)) return value
  const quoted = [...sentence.matchAll(quote)]
  if (quoted.length === 1 && keyOf(quoted[0][1]) === keyOf(form)) {
    const readings = [...value.matchAll(quote)]
    if (readings.length === 1) return readings[0][1]
  }
  const index = sentence.indexOf(form)
  if (index < 0 || index !== sentence.lastIndexOf(form)) return
  if (/^\p{Script=Han}+$/u.test(form)) {
    const proper = /(?:^|\b(?:at|from|to|in|near) )(\p{Lu}[\p{Script=Latin}’'-]+(?: \p{Lu}[\p{Script=Latin}’'-]+){0,3})/gu
    if (index === 0) return value.matchAll(proper).next().value?.[1]
    if (/(?:抵达|[在至向到从])$/u.test(sentence.slice(0, index)) && /^[。！？]*$/u.test(sentence.slice(index + form.length)))
      return [...value.matchAll(proper)].find(match => match.index > 0 && /^[.!?]*$/.test(value.slice(match.index + match[0].length)))?.[1]
  }
  if (index === 0 && /^[,:\s，：]/u.test(sentence.slice(form.length))) {
    const part = /^([\p{Script=Han}·]{2,18}?)(?=来到|回到|走向|看见|记录|发现|报告|检查|带着|位于|站在|停在|出发|抵达|写下|说道|[说问在把将到从向与和为于称是有的，：])/u.exec(value)
    if (part) return part[1]
  }
  if (/\b(?:to|at|from|in|near|toward|through)\s+$/iu.test(sentence.slice(0, index)) &&
      /^[.!?,;:]*$/.test(sentence.slice(index + form.length))) {
    return /(?:来到|回到|抵达|前往|经过|位于|在|向|至|从|到)([\p{Script=Han}·]{2,12})[。，！？；：]*$/u.exec(value)?.[1]
  }
}

export function projectDocument(records, { projectId, docId }) {
  const record = records.record(docId)
  if (record.document.projectId !== projectId)
    throw new KernelError('NOT_FOUND', 'Document not found in this project')
  return record
}

export function inspectTerms(service, input) {
  const records = service.records
  const record = projectDocument(records, input)
  const { document, units } = record
  const { projectId, targetLang } = input
  if (keyOf(document.language) === keyOf(targetLang))
    throw new KernelError('INVALID_ARGUMENT', 'Choose different source and target languages')
  const frozen = service.freezeProject({ projectId })
  const view = records.currentTranslation(record, targetLang)
  const changes = termChanges(records, record, targetLang, view)
  const groups = new Map(), sections = documentSections(units)
  const library = service.documentLibrary(frozen, document.language, targetLang)
  let partial = false
  for (const section of sections) for (const unit of section.units) {
    const { title } = section
    if (!unit.translatable) continue
    const row = view.items[unit.order]
    const source = unit.sourceText.normalize('NFC')
    const folded = keyOf(source)
    const translation = row.decision.type === 'revision' ? row.text.normalize('NFC') : null
    const found = new Map()
    const add = (form, kind, minimum = 2, rule, conflict) => {
      form = form.trim()
      if (!rule && !conflict && (form.length < 2 || form.length > 120 || !/\p{L}/u.test(form))) return
      const key = keyOf(form)
      if (!rule && !conflict && (found.size >= 160 || groups.size >= 8192 && !groups.has(key))) {
        partial = true
        return
      }
      if (!found.has(key)) found.set(key, { form, kind, minimum, rule, conflict })
    }
    if (frozen.libraries.length) {
      const resolved = service.resolveTerms({ frozen, sourceLanguage: document.language, targetLanguage: targetLang,
        sourceId: document.sourceId, text: source,
        ...(typeof unit.locator?.sectionId === 'string' ? { sectionId: unit.locator.sectionId } : {}) })
      for (const rule of resolved.terms) add(rule.source, 'library', 1, rule)
      for (const conflict of resolved.conflicts) add(conflict.source, 'library', 1, null, conflict)
    }
    if (source.length > 32000) partial = true
    forms(source.slice(0, 32000), add)
    for (const [key, { form, kind, minimum, rule, conflict }] of found) {
      const term = groups.get(key) ?? { source: form, kind, minimum, records: 0, missing: 0,
        expected: new Set(), variants: new Set(), examples: [], chapters: new Set(), rules: new Map() }
      groups.set(key, term)
      term.records++
      term.minimum = Math.min(minimum, term.minimum)
      if (title) term.chapters.add(section)
      if (rule) {
        term.rules.set(JSON.stringify([rule.libraryId, rule.entryId]), rule)
        term.expected.add(rule.target)
      }
      if (conflict) {
        term.conflict = true
        for (const item of conflict.alternatives) term.expected.add(item.target)
      }
      const mismatch = rule && translation && !service.containsTarget(translation, rule.target)
      if (mismatch) term.missing++
      const observed = wording(source, form, translation)
      const additional = observed && !term.variants.has(observed)
      if (observed && term.variants.size < 8) term.variants.add(observed)
      if (term.examples.length < 4 || mismatch || additional) {
        const start = Math.max(0, folded.indexOf(key) - 45)
        const sample = { unitId: unit.id, order: unit.order, source: source.slice(start, start + 160).toWellFormed(),
          ...(title ? { section: title } : {}), ...(translation ? { translation: translation.slice(0, 180).toWellFormed() } : {}),
          ...(mismatch ? { mismatch: true } : {}), ...(observed ? { observed } : {}) }
        if (term.examples.length < 4) term.examples.push(sample)
        else if (additional || (mismatch && !term.examples.some(s => s.mismatch))) term.examples[3] = sample
      }
    }
  }
  const items = []
  for (const term of groups.values()) {
    if (term.records < term.minimum) continue
    const rules = [...term.rules.values()]
    const rule = rules.length === 1 ? rules[0] : null
    const managed = rule && rule.libraryId === library?.libraryId &&
      library.entries.find(entry => entry.id === rule.entryId && entry.source === rule.source &&
        entry.scope?.projectId === projectId && !entry.scope.sectionId && !entry.scope.domains &&
        !entry.aliases?.length && !entry.contextKeywords?.length)
    const issue = term.conflict ? 'conflict' : term.missing ? 'mismatch' :
      !rules.length && term.variants.size > 1 ? 'variants' : null
    items.push({ source: term.source, kind: rules.length ? 'library' : term.kind, count: term.records,
      chapters: term.chapters.size, expected: [...term.expected], variants: [...term.variants],
      issue, missing: term.missing, examples: term.examples,
      editable: !term.conflict && (!rules.length || !!managed),
      ...(managed ? { entryId: rule.entryId, scope: managed.scope.sourceId ? 'source' : 'project' } : {}) })
  }
  items.sort((a, b) => Number(!!b.issue) - Number(!!a.issue) || Number(!!b.expected.length) - Number(!!a.expected.length) ||
    b.chapters - a.chapters || b.count - a.count)
  return { items, total: items.length, flagged: items.filter(item => item.issue).length, partial,
    chapters: sections.filter(section => section.title).length, canSetContext: canSetContext(record, targetLang),
    reviewKey: digest([document.id, targetLang, frozen, view.items.map(row => row.decision.revisionId ?? null)]),
    refresh: { key: changes.key, count: changes.selected.length, protectedCount: changes.protectedUnits.length,
      conflictCount: changes.conflicts.length, orders: changes.selected.slice(0, 12).map(row => row.order),
      protectedOrders: changes.protectedUnits.slice(0, 12),
      ...(changes.protectedUnits.length ? { firstProtectedUnitId: view.items[changes.protectedUnits[0]].unit.id } : {}) } }
}
