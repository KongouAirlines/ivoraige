// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.

import { randomUUID } from 'node:crypto'
import { Service, StorageDomain, z } from '../dist/dsh.mjs'
import { digest } from './basis.mjs'
import { inspectTerms, projectDocument } from './document-terms.mjs'
import { KernelError } from './errors.mjs'

const str = z.string().trim().min(1)
const ref = str.max(240)
const language = z.string().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/)
const sourceRef = str.max(32_768)
const scopeSchema = z.object({ sourceId: sourceRef.optional(), projectId: ref.optional(), sectionId: ref.optional(),
  domains: z.array(ref).min(1).max(25).optional() }).strict()
const evidenceSchema = z.object({ sourceId: sourceRef, excerpt: str.max(4000), line: z.number().int().positive().optional() }).strict()
const entrySchema = z.object({
  id: ref.optional(), source: str.max(240), target: str.max(240), aliases: z.array(str.max(240)).max(25).optional(),
  sourceLanguage: language, targetLanguage: language, caseSensitive: z.boolean().optional(),
  category: z.enum(['general', 'specialized']), status: z.enum(['candidate', 'confirmed']),
  scope: scopeSchema.optional(), evidence: evidenceSchema.optional(),
  definition: str.max(4000).optional(), contextKeywords: z.array(str.max(240)).min(1).max(25).optional(),
}).strict()
const referenceSchema = z.object({ libraryId: ref, revisionId: ref }).strict()
export const projectTermsSnapshotSchema = z.object({ projectId: ref, selectionId: ref.nullable(), libraries: z.array(referenceSchema).max(100) }).strict()
const revisionSchema = z.object({
  libraryId: ref, revisionId: ref, previousRevisionId: ref.nullable(), name: str.max(160),
  entries: z.array(entrySchema.extend({ id: ref })).max(4000), createdAt: z.string(),
}).strict()
const librarySchema = z.object({ latest: ref, versions: z.array(revisionSchema).min(1) }).strict()
const attachmentSchema = z.object({ selectionId: ref, libraryIds: z.array(ref).max(100) }).strict()
const saveSchema = z.object({ libraryId: ref.optional(), expectedRevisionId: ref.optional(),
  name: str.max(160), entries: z.array(entrySchema).max(4000) }).strict()
const setSchema = z.object({ projectId: ref, expectedSelectionId: ref.nullable().optional(), libraryIds: z.array(ref).max(100) }).strict()
const referenceInput = z.object({ libraryId: ref, revisionId: ref.optional() }).strict()
const resolveSchema = z.object({
  frozen: projectTermsSnapshotSchema, sourceLanguage: language, targetLanguage: language, text: z.string(),
  sourceId: sourceRef.optional(), sectionId: ref.optional(), domains: z.array(ref).optional(),
}).strict()
const buildSchema = z.object({ sourceId: sourceRef, sourceLanguage: language, targetLanguage: language,
  text: str.max(1_000_000), projectId: ref.optional() }).strict()

const spec = StorageDomain.defineDomain({ name: 'ivoraige_project_terms', version: 1, layout: 'per-record',
  tables: { libraries: StorageDomain.domainTable(librarySchema), projects: StorageDomain.domainTable(attachmentSchema) } })
const id = kind => `${kind}.${randomUUID()}`
const clone = structuredClone
const normalized = value => value.normalize('NFC')
const folded = value => normalized(value).toLowerCase()
const notFound = (key, value) => { throw new KernelError('NOT_FOUND', `${key} not found`, { [key]: value }) }

function parse(schema, value) {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  throw new KernelError('INVALID_ARGUMENT', 'Invalid term library input', {
    fields: result.error.issues.map(issue => issue.path.join('.')),
  })
}

function normalizedEntry(entry) {
  const scope = entry.scope
  if (entry.sourceLanguage.toLowerCase() === entry.targetLanguage.toLowerCase())
    throw new KernelError('INVALID_ARGUMENT', 'A term entry requires distinct source and target languages')
  if (entry.category === 'specialized' && (!scope || (!scope.sourceId && !scope.projectId && !scope.domains?.length)))
    throw new KernelError('INVALID_ARGUMENT', 'Specialized terms require an explicit source, project or domain')
  if (scope?.sectionId && !scope.sourceId)
    throw new KernelError('INVALID_ARGUMENT', 'Section term scope requires a source')
  return { ...entry, id: entry.id ?? id('term'), source: normalized(entry.source), target: normalized(entry.target),
    ...(entry.aliases ? { aliases: [...new Set(entry.aliases.map(normalized))] } : {}),
    ...(entry.contextKeywords ? { contextKeywords: [...new Set(entry.contextKeywords.map(normalized))] } : {}),
    ...(scope?.domains ? { scope: { ...scope, domains: [...new Set(scope.domains)].sort() } } : {}) }
}

const unrelated = (expected, actual) => expected && expected !== actual
function inScope(scope, sourceId, projectId, sectionId, domains) {
  if (!scope) return true
  return !unrelated(scope.sourceId, sourceId) && !unrelated(scope.projectId, projectId) &&
    !unrelated(scope.sectionId, sectionId) && (!scope.domains || scope.domains.some(domain => domains.includes(domain)))
}
const word = '[\\p{L}\\p{N}\\p{M}\\p{Pc}]'
const wordEdge = new RegExp(`^${word}$`, 'u')
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u
const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function compile(form, caseSensitive) {
  // Symbol aliases do not match inside variables; CJK/Thai literal terms do not
  // require surrounding spaces. No arbitrary regex comes from a library.
  const chars = [...form]
  const open = !unspaced.test(chars[0]) && wordEdge.test(chars[0]) ? `(?<!${word})` : ''
  const close = !unspaced.test(chars.at(-1)) && wordEdge.test(chars.at(-1)) ? `(?!${word})` : ''
  return new RegExp(`${open}${escaped(form)}${close}`, caseSensitive ? 'u' : 'iu')
}

export class ProjectTerms {
  static inject = ['storageDomain', 'ivoraige.records']

  constructor(ctx) {
    this.ctx = ctx
    this.records = ctx.get('ivoraige.records')
    this.pending = Promise.resolve()
    this.matchers = new WeakMap()
    this.ready = ctx.get('storageDomain').open(spec).then(domain => {
      this.domain = domain
      this.libraries = domain.table('libraries')
      this.projects = domain.table('projects')
    })
  }

  async [Service.init]() {
    await this.ready
    this.ctx.effect(function* () {
      yield async () => { await this.pending; await this.domain.close() }
      yield this.ctx.reflect.provide('ivoraige.projectTerms', this)
    }.bind(this), 'ivoraige.projectTerms lifecycle')
  }

  #write(fn) {
    const result = this.pending.then(fn)
    this.pending = result.catch(() => {})
    return result
  }

  #library(libraryId) { return this.libraries.get(libraryId) ?? notFound('libraryId', libraryId) }

  listLibraries() {
    return [...this.libraries.entries()].map(([libraryId, row]) => {
      const entry = row.versions.find(item => item.revisionId === row.latest)
      return { libraryId, revisionId: entry.revisionId, name: entry.name,
        confirmedCount: entry.entries.filter(item => item.status === 'confirmed').length,
        entryCount: entry.entries.length }
    })
  }

  #version({ libraryId, revisionId }) {
    const row = this.#library(libraryId)
    const resolvedId = revisionId ?? row.latest
    return row.versions.find(item => item.revisionId === resolvedId) ?? notFound('revisionId', resolvedId)
  }

  getLibrary(input) { return clone(this.#version(parse(referenceInput, input))) }

  saveLibrary(input) {
    const { libraryId, expectedRevisionId, name, entries } = parse(saveSchema, input)
    if (!libraryId && expectedRevisionId)
      throw new KernelError('INVALID_ARGUMENT', 'A new library has no previous revision')
    const terms = entries.map(normalizedEntry)
    if (new Set(terms.map(item => item.id)).size !== terms.length)
      throw new KernelError('INVALID_ARGUMENT', 'Duplicate term entry identity')
    return this.#write(() => this.#storeRevision(libraryId ?? id('termlib'), expectedRevisionId, name, terms, !libraryId))
  }

  async #storeRevision(libraryId, expectedRevisionId, name, entries, create) {
    const current = create ? null : this.#library(libraryId)
    if (current && current.latest !== expectedRevisionId)
      throw new KernelError('CONFLICT', 'Term library changed; reload before saving', { revisionId: current.latest })
    const version = { libraryId, revisionId: id('termrev'), previousRevisionId: current?.latest ?? null,
      name, entries, createdAt: new Date().toISOString() }
    await this.libraries.put(libraryId, { latest: version.revisionId, versions: [...(current?.versions ?? []), version] })
    return clone(version)
  }

  getProjectTerms({ projectId }) {
    this.records.getProject(projectId)
    const current = this.projects.get(projectId)
    return current ? { projectId, ...clone(current) } : { projectId, selectionId: null, libraryIds: [] }
  }

  setProjectTerms(input) {
    const { projectId, expectedSelectionId, libraryIds } = parse(setSchema, input)
    if (new Set(libraryIds).size !== libraryIds.length)
      throw new KernelError('INVALID_ARGUMENT', 'Duplicate selected library')
    return this.#write(async () => {
      const current = this.getProjectTerms({ projectId })
      if (current.selectionId !== (expectedSelectionId ?? null))
        throw new KernelError('CONFLICT', 'Project terms selection changed; reload before saving', { selectionId: current.selectionId })
      for (const libraryId of libraryIds) this.#library(libraryId)
      // An older app must not accept a job that silently omits this selection.
      if (libraryIds.length) this.records.activateProjectTerms()
      const selection = { selectionId: id('termselection'), libraryIds }
      await this.projects.put(projectId, selection)
      return { projectId, ...clone(selection) }
    })
  }

  freezeProject({ projectId }) {
    const { selectionId, libraryIds } = this.getProjectTerms({ projectId })
    return { projectId, selectionId, libraries: libraryIds.map(libraryId => ({
      libraryId, revisionId: this.#library(libraryId).latest,
    })) }
  }

  resolveTerms(input) {
    const { frozen, sourceLanguage, targetLanguage, text, sourceId, sectionId, domains = [] } = parse(resolveSchema, input)
    const matches = new Map()
    const source = normalized(text)
    for (const reference of frozen.libraries) {
      const version = this.#version(reference)
      for (const entry of version.entries) {
        if (entry.status !== 'confirmed' || !inScope(entry.scope, sourceId, frozen.projectId, sectionId, domains)) continue
        if (folded(entry.sourceLanguage) !== folded(sourceLanguage) || folded(entry.targetLanguage) !== folded(targetLanguage)) continue
        let matcher = this.matchers.get(entry)
        if (!matcher) {
          matcher = { keywords: entry.contextKeywords?.map(keyword => compile(keyword, false)),
            forms: [...new Set([entry.source, ...(entry.aliases ?? [])])].map(form => [form, compile(form, entry.caseSensitive)]) }
          this.matchers.set(entry, matcher)
        }
        if (matcher.keywords && !matcher.keywords.some(keyword => keyword.test(source))) continue
        for (const [form, regex] of matcher.forms) {
          if (!regex.test(source)) continue
          const key = folded(form)
          const rows = matches.get(key) ?? []
          rows.push({ source: form, target: entry.target, entryId: entry.id, ...reference,
            ...(entry.definition ? { definition: entry.definition } : {}),
            ...(entry.scope ? { scope: entry.scope } : {}) })
          matches.set(key, rows)
        }
      }
    }
    const terms = [], conflicts = []
    for (const [, rows] of [...matches].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) {
      const different = rows.some(item => item.target !== rows[0].target || item.definition !== rows[0].definition)
      if (different) conflicts.push({ source: rows[0].source, alternatives: rows })
      else terms.push(rows[0])
    }
    // Key covers the actual choices and their applicability, not an unrelated
    // edit to another term in the same library. Frozen library references are
    // nevertheless retained by the calling run for provenance.
    const effective = terms.map(({ revisionId: _unused, ...term }) => term)
    const termConstraintSetId = effective.length ? `termset.${digest(effective)}` : 'none'
    return { terms, conflicts, termConstraintSetId }
  }

  containsTarget(text, target) {
    return compile(target, false).test(normalized(text))
  }

  #documentPrefix(projectId, from, to) {
    return 'termlib.document.' + digest([projectId, folded(from), folded(to)]) + '.'
  }

  documentLibrary(frozen, from, to) {
    const prefix = this.#documentPrefix(frozen.projectId, from, to)
    const reference = frozen.libraries.find(row => row.libraryId.startsWith(prefix))
    if (reference) return this.#version(reference)
  }

  confirmDocumentTerm(input) {
    return this.#write(async () => {
      const { projectId, source, targetLang, target, scope, reviewKey } = input
      const { document } = projectDocument(this.records, input)
      const report = inspectTerms(this, input)
      const term = report.items.find(row => row.source === source)
      if (report.reviewKey !== reviewKey || !term?.editable || term.entryId && scope !== term.scope)
        throw new KernelError('CONFLICT', 'The term or project library changed. Refresh the term check.')
      const frozen = this.freezeProject({ projectId })
      const current = this.documentLibrary(frozen, document.language, targetLang)
      if (!current && frozen.libraries.length >= 100 || !term.entryId && current?.entries.length >= 4000)
        throw new KernelError('PRECONDITION_FAILED', 'The project or its term library is full')
      const previous = current?.entries.find(entry => entry.id === term.entryId)
      const entry = normalizedEntry(parse(entrySchema, previous ? { ...previous, target } : {
        source, target, sourceLanguage: document.language, targetLanguage: targetLang,
        category: 'specialized', status: 'confirmed', caseSensitive: term.kind === 'name' || term.kind === 'place',
        scope: { projectId, ...(scope === 'source' ? { sourceId: document.sourceId } : {}) },
        evidence: { sourceId: document.sourceId, excerpt: term.examples[0].source },
      }))
      const entries = previous ? current.entries.map(row => row.id === previous.id ? entry : row) :
        [...(current?.entries ?? []), entry]
      const name = current?.name ?? (this.records.getProject(projectId).title.slice(0, 90).toWellFormed() +
        ' · ' + document.language + ' → ' + targetLang).slice(0, 160)
      const libraryId = current?.libraryId ?? this.#documentPrefix(projectId, document.language, targetLang) + randomUUID()
      // Keep the selection and library writes under the same owner queue.
      // A detached library is never silently selected again.
      if (!current) this.records.activateProjectTerms()
      const revision = await this.#storeRevision(libraryId, current?.revisionId, name, entries, !current)
      if (!current) {
        const libraryIds = [...frozen.libraries.map(row => row.libraryId), libraryId]
        try {
          await this.projects.put(projectId, { selectionId: id('termselection'), libraryIds })
        } catch (error) {
          // Only this operation could have written the unattached first version.
          await this.libraries.delete(libraryId)
          throw error
        }
      }
      return { libraryId, revisionId: revision.revisionId, entryId: entry.id }
    })
  }

  buildCandidates(input) {
    const { sourceId, sourceLanguage, targetLanguage, text, projectId } = parse(buildSchema, input)
    if (folded(sourceLanguage) === folded(targetLanguage))
      throw new KernelError('INVALID_ARGUMENT', 'A bilingual glossary requires distinct source and target languages')
    if (projectId) this.records.getProject(projectId)
    // Recognize explicit bilingual glossary rows only (TSV, optionally with
    // definition). No model call, inferred translation, or implicit confirmation.
    const entries = []
    const lines = text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index++) {
      const raw = lines[index]
      const columns = raw.split('\t').map(value => value.trim())
      if (columns.length < 2 || columns.length > 3 || !columns[0] || !columns[1] ||
          columns[0].length > 240 || columns[1].length > 240 || raw.length > 4000) continue
      if (index === 0 && /^(?:source|source term|原文|原词)$/iu.test(columns[0]) &&
          /^(?:target|target term|translation|译名|译文)$/iu.test(columns[1])) continue
      entries.push({ source: normalized(columns[0]), target: normalized(columns[1]), sourceLanguage, targetLanguage,
        category: 'specialized', status: 'candidate', scope: { sourceId, ...(projectId ? { projectId } : {}) },
        evidence: { sourceId, line: index + 1, excerpt: raw.trim() },
        ...(columns[2] ? { definition: normalized(columns[2]) } : {}) })
      if (entries.length === 4000) break
    }
    return { entries, ...(entries.length ? {} : { diagnostic: 'No explicit bilingual glossary rows found' }) }
  }
}
