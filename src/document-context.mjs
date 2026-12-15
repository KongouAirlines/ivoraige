// SPDX-License-Identifier: MIT
import { digest, sameBasis } from './basis.mjs'

// Heading units are supplied by the source adapter. Plain text may instead
// have an explicit, short chapter line. Do not infer sections from page breaks.
function heading(unit) {
  if (!unit.translatable || !['body', 'heading'].includes(unit.kind)) return
  const text = unit.sourceText.trim()
  if (unit.kind === 'heading') return text.slice(0, 220).toWellFormed()
  if (text.length > 120 || /[\r\n]/.test(text)) return
  if (/^(?:(?:chapter|part|section|book)\s+(?:[0-9]+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b|第[零〇一二三四五六七八九十百千万两\d]+[章节卷部篇回])(?:\s|[.：:—–-]|$)/iu.test(text)) return text
}

export function documentSections(units) {
  const sections = []
  let current
  for (const unit of units) {
    const title = heading(unit)
    if (title || !current) {
      current = { title, units: [] }
      sections.push(current)
    }
    current.units.push(unit)
  }
  return sections
}

export function canSetContext(record, targetLang) {
  return !!record.document.projectId && !record.revisions.some(row => row.targetLang === targetLang) &&
    !record.tasks?.some(task => task.targetLang === targetLang)
}

// Source-only windows keep an edit to a translation from invalidating the
// next paragraph. Bound each side, preserving the part nearest to the unit.
export function documentWindows(units) {
  const result = new Map()
  for (const { title, units: group } of documentSections(units)) {
    const prose = group.filter(u => u.translatable && (u.kind === 'body' || u.kind === 'heading'))
    for (let i = 0; i < prose.length; i++) {
      const clip = (index, length) => {
        const text = prose[index]?.sourceText
        if (!text) return null
        return (index < i ? text.slice(-length) : text.slice(0, length)).toWellFormed()
      }
      result.set(prose[i].id, { before: clip(i - 1, 900), after: clip(i + 1, 900),
        earlier: clip(i - 2, 320), later: clip(i + 2, 320),
        sectionTitle: title && i > 1 ? title.toWellFormed() : null })
    }
  }
  return result
}

// A term-only change is a much narrower condition than "outdated". Keep
// protected drafts visible for manual review without selecting them to run.
export function termChanges(records, record, targetLang, view) {
  const rows = view ?? records.currentTranslation(record, targetLang)
  const revisions = new Map(record.revisions.map(row => [row.id, row]))
  const selected = [], protectedUnits = [], conflicts = []
  for (const { unit, decision, outdated } of rows.items) {
    if (!outdated || decision.type !== 'revision') continue
    const current = records.basis(record, unit, targetLang)
    const previous = revisions.get(decision.revisionId)
    const old = previous.basis
    if (old.termConstraintSetId === current.termConstraintSetId) continue
    if (current.termConstraintSetId.startsWith('termset.conflict.')) {
      conflicts.push(unit.order)
      continue
    }
    const librarySet = basis => basis.termConstraintSetId === 'none' ||
      (/^termset\.[a-f0-9]{64}$/.test(basis.termConstraintSetId) && !!basis.effectiveTerms?.length)
    const { effectiveTerms, ...rest } = old
    const comparable = { ...rest, termConstraintSetId: current.termConstraintSetId, reuseKey: current.reuseKey,
      ...(current.effectiveTerms ? { effectiveTerms: current.effectiveTerms } : {}) }
    if (decision.status !== 'draft' || previous.origin !== 'machine' || previous.copiedFromRevisionId ||
        !sameBasis(comparable, current) || !librarySet(old) || !librarySet(current)) {
      protectedUnits.push(unit.order)
      continue
    }
    selected.push({ unitId: unit.id, order: unit.order, revisionId: previous.id, basisKey: digest(current) })
  }
  return { key: digest([record.document.id, targetLang, selected]), selected, protectedUnits, conflicts }
}
