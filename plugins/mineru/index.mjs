// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.

import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

class KernelError extends Error {
  constructor(code, message, details = {}, options = {}) {
    super(message, options)
    this.code = code
    this.details = details
  }
}

const ENGINE_VERSION = '4.0.10'
const BINDING_VERSION = 1
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const runner = fileURLToPath(new URL('./runner.py', import.meta.url))
// Resolve aliases in existing ancestors too: the store may not exist when a
// DSH profile activates, and macOS /var or Windows short/cased names differ
// from the physical store path supplied by the host lock.
function canonicalPath(value) {
  let path = resolve(value)
  const suffix = []
  for (;;) {
    try { return resolve(realpathSync.native(path), ...suffix) }
    catch (error) {
      if (error.code !== 'ENOENT' || dirname(path) === path) throw error
      suffix.unshift(basename(path))
      path = dirname(path)
    }
  }
}
// Preserve the physical path's case: NTFS directories can opt into
// case-sensitive names, where A.sqlite and a.sqlite are different stores.
const ownerOf = storePath => sha256(canonicalPath(storePath))
const bundleOf = (root, storePath, sourceDigest, parseOptions) =>
  join(root, 'sources', `${ownerOf(storePath)}-${sha256(JSON.stringify({ sourceDigest,
    ...parseOptions, engineVersion: ENGINE_VERSION }))}`)
const fail = (code, message) => { throw new KernelError(code, message) }
const months = 'January February March April May June July August September October November December'.toLowerCase().split(' ')
// Accept only year-first numeric dates. In particular, never infer whether
// 02/06/2026 means 2 June or 6 February from the requested language.
function cellDate(value) {
  const en = /^(\d{1,2})\s+([A-Za-z]{3,9})(?:\s+(\d{4}))?$/.exec(value)
  if (en) {
    const name = en[2].toLowerCase()
    const month = months.findIndex(m => m === name || m.slice(0, 3) === name) + 1
    if (month) return [en[3], month, Number(en[1])]
  }
  const zh = /^(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]$/u.exec(value)
  if (zh) return [zh[1], Number(zh[2]), Number(zh[3])]
  const iso = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(value)
  if (iso) return [iso[1], Number(iso[3]), Number(iso[4])]
}
function validDate([year, month, day]) {
  const y = Number(year ?? 2000)
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
  return y > 0 && day >= 1 && day <= [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month]
}
const numbers = value => (value.match(/[+−-]?\d+(?:[.:,]\d+)*/g) ?? []).join(' ')
function sameCell(source, target) {
  if (source === target) return true
  const date = cellDate(source)
  if (date) return validDate(date) && isDeepStrictEqual(date, cellDate(target))
  if (!target || !/\p{L}/u.test(source) || /^[A-Za-z](?:[A-Za-z]{0,2}[-.]\d+)?$/.test(source)) return false
  return numbers(source) === numbers(target)
}
const validPages = (indices, count) => Array.isArray(indices) && indices.length <= count &&
  new Set(indices).size === indices.length && indices.every(i => Number.isSafeInteger(i) && i >= 0 && i < count)

function pageNotice(label, indices) {
  if (!indices?.length) return label
  const pages = [...indices].sort((a, b) => a - b)
  const groups = []
  for (let i = 0; i < pages.length;) {
    const first = pages[i++]
    while (i < pages.length && pages[i] === pages[i - 1] + 1) i++
    const last = pages[i - 1]
    groups.push(first === last ? String(first + 1) : (first + 1) + '–' + (last + 1))
  }
  return label + ': ' + groups.slice(0, 20).join(', ') + (groups.length > 20 ? ' … (' + pages.length + ')' : '')
}
const tokens = text => text.match(/<\/?[biuslf]\d+>/g) ?? []
function rejectText(unit) {
  throw new KernelError('PRECONDITION_FAILED', 'Keep the original MinerU markers, table cells and numbers',
    { unitId: unit.id, diagnostic: 'placeholder-mismatch' })
}
function gridRows(unit, text) {
  return text.trim().split(/\r?\n/).map(line => {
    if (/[\r\v\f\u001c-\u001e\u0085\u2028\u2029]/.test(line)) rejectText(unit)
    const split = line.trim().split('|')
    if (split[0] !== '' || split.at(-1) !== '' || split.length < 3) rejectText(unit)
    return split.slice(1, -1).map(cell => cell.trim())
  })
}
function alignedRows(unit, text) {
  const source = gridRows(unit, unit.sourceText), translated = gridRows(unit, text)
  if (source.length < 2 || source.length !== translated.length ||
      source.some((row, i) => row.length !== source[0].length || row.length !== translated[i].length) ||
      source[1].some(cell => cell !== '---') || !isDeepStrictEqual(source[1], translated[1])) rejectText(unit)
  return { source, translated }
}

// A generated measurement must retain the unit as well as its value. This
// additional guard does not reinterpret existing or manually edited drafts.
const measurement = /^[+−-]?\d+(?:[.,]\d+)*\s*([a-zA-Zµμ°%‰Ω]+(?:[·/][a-zA-Zµμ°%‰Ω]+)*[²³]?)$/u
const anchor = value => cellDate(value)?.join('-') ?? value
function recoverCandidate(binding, unit, text) {
  if (binding?.projectionVersion !== 3 || !unit.locator.grid) return
  if (tokens(text).length) rejectText(unit)
  const { source, translated } = alignedRows(unit, text)
  const kept = [], displaced = new Set(), replacements = new Set()
  let changed = false
  for (const [i, row] of source.entries()) {
    if (i === 1) continue
    for (const [j, before] of row.entries()) {
      const after = translated[i][j]
      if (before === after) continue
      // A recognizable value moved from a different position can indicate
      // reordering even if the translated dates use another notation.
      const from = anchor(before), to = anchor(after)
      if (from !== to) {
        if (from) displaced.add(from)
        if (to) replacements.add(to)
      }
      const symbol = !cellDate(before) && measurement.exec(before)?.[1]
      if (sameCell(before, after) && (!symbol || symbol === measurement.exec(after)?.[1])) {
        changed = true
        continue
      }
      translated[i][j] = before
      kept.push('R' + (i || 1) + 'C' + (j + 1))
    }
  }
  if ([...displaced].some(value => replacements.has(value))) rejectText(unit)
  if (!kept.length) return
  if (!changed) rejectText(unit)
  const locations = kept.slice(0, 20).join(', ') + (kept.length > 20 ? ' … (' + kept.length + ')' : '')
  return {
    text: translated.map(row => '| ' + row.join(' | ') + ' |').join('\n'),
    warning: 'Table cells kept the original text: ' + locations,
  }
}
function checkedText(binding, unit, text) {
  if (binding?.projectionVersion !== 3) return text
  const { markers, grid } = unit.locator
  const reject = () => rejectText(unit)
  const actual = tokens(text)
  if (actual.length !== (markers?.length ?? 0) || actual.some((value, i) => value !== markers[i][0])) reject()
  if (markers) {
    const parts = text.split(/<\/?[biuslf]\d+>/g)
    for (let i = 0; i < markers.length; i++) {
      if (/^<[biusl]/.test(markers[i][0]) && !parts[i + 1].trim()) reject()
    }
  }
  if (grid) {
    const { source, translated } = alignedRows(unit, text)
    if (source.some((row, i) => row.some((cell, j) => !sameCell(cell, translated[i][j])))) reject()
  }
  return text
}
function readableText(binding, unit, text) {
  if (binding.projectionVersion !== 3) return text
  const { markers, affixes } = unit.locator
  if (affixes) return affixes[0] + text + affixes[1]
  if (!markers) return text
  const labels = new Map(markers)
  return text.replace(/<\/?[biuslf]\d+>/g, token => labels.get(token) ?? token)
}

const natural = new Set(['text', 'doc_title', 'paragraph_title', 'title', 'paragraph', 'caption',
  'list_item', 'list-item', 'footnote'])
function unitKind(type) {
  if (type === 'title' || type === 'heading' || type === 'doc_title' || type === 'paragraph_title') return 'heading'
  if (type === 'caption') return 'caption'
  if (type === 'formula' || type === 'equation') return 'formula'
  if (type === 'code') return 'code'
  if (type === 'reference') return 'reference'
  if (natural.has(type)) return 'body'
  return 'other'
}

function containsText(value) {
  if (typeof value === 'string') return !!value.trim()
  if (Array.isArray(value)) return value.some(containsText)
  return value && typeof value === 'object' && (containsText(value.content) || containsText(value.text))
}

function unavailableMessage(error) {
  if (error.code !== 'COMPONENT_MISSING' || error.details?.sidecarCode !== -32002) return null
  const { component, reason } = error.details.sidecarData ?? {}
  if (component === 'mineru') {
    if (reason === 'missing') return 'MinerU 4.0.10 is not installed'
    if (reason === 'incompatible') return 'MinerU 4.0.10 is required'
  }
  if (component === 'docvortex') {
    if (reason === 'missing') return 'DocVortex 0.6.21 is not installed'
    if (reason === 'incompatible') return 'DocVortex 0.6.21 is required'
  }
  return null
}

// The middle JSON and assets remain opaque to the host. Structured content is
// only a source projection; it is not a replacement for the saved MiddleJson.
export function projectStructured(middle, structured, bundle, files, { projectionVersion = 2, projection } = {}) {
  if (![1, 2, 3].includes(projectionVersion))
    fail('PRECONDITION_FAILED', 'MinerU text projection version is unsupported')
  if (middle?.schema !== 'docvortex.middle' || middle.schema_version !== '2.0' ||
      !Array.isArray(middle.pages) || !Array.isArray(structured?.pages))
    fail('UPSTREAM_FAILURE', 'MinerU returned an unsupported document structure')
  if (projectionVersion === 3 && (projection?.version !== 3 || !projection.items ||
      typeof projection.items !== 'object' || Array.isArray(projection.items)))
    fail('UPSTREAM_FAILURE', 'MinerU translation projection is missing')
  const slots = new Map(projectionVersion === 3 ? Object.entries(projection.items) : [])
  const units = []
  const add = unit => {
    if (projectionVersion === 3) {
      const loc = unit.locator
      const path = loc.itemPath ?? (loc.part ? [loc.childOrder] : [])
      const key = [loc.pageIndex, loc.blockIndex, ...path].join('/')
      const type = middle.pages[loc.pageIndex].blocks[loc.blockIndex].type
      const table = !loc.part && type === 'table'
      const slot = slots.get(key)
      if (slot !== undefined) {
        if (!slot || typeof slot.text !== 'string' || !slot.text.trim() || typeof slot.editable !== 'boolean' ||
            (!loc.part && !table && !['text', 'doc_title', 'paragraph_title', 'page_footnote'].includes(type)) ||
            (table ? slot.grid !== true || !slot.editable || slot.markers : slot.grid !== undefined) ||
            (slot.editable && !slot.markers && tokens(slot.text).length) ||
            (slot.affixes !== undefined && (type !== 'index' || !Array.isArray(slot.affixes) ||
              slot.affixes.length !== 2 || slot.affixes.some(s => typeof s !== 'string') || slot.markers)) ||
            (slot.markers !== undefined && (!Array.isArray(slot.markers) ||
              slot.markers.some(pair => !Array.isArray(pair) || pair.length !== 2 ||
                typeof pair[0] !== 'string' || typeof pair[1] !== 'string') ||
              JSON.stringify(tokens(slot.text)) !== JSON.stringify(slot.markers.map(pair => pair[0])))))
          fail('UPSTREAM_FAILURE', 'MinerU translation slot is invalid')
        slots.delete(key)
        unit.sourceText = slot.text
        unit.translatable = slot.editable
        if (slot.markers) loc.markers = slot.markers
        if (slot.grid) loc.grid = true
        if (slot.affixes) loc.affixes = slot.affixes
      } else if (unit.translatable) {
        fail('UPSTREAM_FAILURE', 'MinerU translation slot is missing')
      } else if (table && middle.pages[loc.pageIndex].blocks[loc.blockIndex].content?.some(
        child => child.type === 'table_body' && child.image_path)) {
        unit.sourceText = '[table]'
      }
    }
    units.push({ ...unit, order: units.length })
  }
  let nestedText = false
  const pages = new Map(structured.pages.map(page => [page.page_idx, page]))
  if (pages.size !== structured.pages.length || pages.size !== middle.pages.length)
    fail('UPSTREAM_FAILURE', 'MinerU page identities do not align')
  const visited = new Set()
  for (const page of middle.pages) {
    const pageIndex = page.page_idx
    const view = pages.get(pageIndex)
    // ParseResult.to_dict(skip_defaults=True) omits blocks on a blank leaf.
    // Only accept the omission if the independent structured view is empty.
    const blocks = page.blocks === undefined ? [] : page.blocks
    if ((projectionVersion === 3 && pageIndex !== visited.size) ||
        !Number.isSafeInteger(pageIndex) || pageIndex < 0 || visited.has(pageIndex) || !Array.isArray(blocks) ||
        !view || !Array.isArray(view.blocks) || view.blocks.length !== blocks.length)
      fail('UPSTREAM_FAILURE', 'MinerU structured pages do not align with MiddleJson')
    visited.add(pageIndex)
    const order = [...blocks.keys()]
    // OCR can return a full-width bottom note before the page title.
    // Move only explicit notes. Keep source locators and column order intact.
    if (projectionVersion === 3 && ['text', 'page_footnote'].includes(blocks[0]?.type) &&
        blocks[0].bbox?.[1] >= 0.8 && blocks[0].bbox[2] - blocks[0].bbox[0] >= 0.5 &&
        (blocks[0].type === 'page_footnote' || /^\s*(?:Notes?\b|注[\s：:0-9])/iu.test(blocks[0].content?.[0]?.content)) &&
        blocks.some(b => b?.type === 'text' && b.bbox?.[3] < blocks[0].bbox[1])) order.push(order.shift())
    for (const blockIndex of order) {
      const block = blocks[blockIndex]
      const rendered = view.blocks[blockIndex]
      // MinerU 4.0.10 structured content deliberately omits MiddleJson's
      // index (which may have gaps). Its stable alignment here is page,
      // ordered position, type and bbox, not a fabricated structured index.
      if (block?.type !== rendered?.type || !Array.isArray(block.bbox) ||
          JSON.stringify(block.bbox) !== JSON.stringify(rendered.bbox))
        fail('UPSTREAM_FAILURE', 'MinerU structured block identity differs from MiddleJson')
      const content = rendered.content
      const text = typeof content === 'string' ? content :
        typeof content?.text === 'string' ? content.text : ''
      const translatable = natural.has(block.type) && !!text.trim()
      const sourceText = text.trim() ? text : `[${block.type ?? 'block'}]`
      const parentLocator = { pageIndex, blockIndex, index: block.index,
        ...(Array.isArray(block.bbox) ? { bbox: block.bbox } : {}) }
      const annotations = (part, field) => {
        const entries = rendered[field] ?? []
        if (!Array.isArray(entries) || (entries.length && !Array.isArray(block.content)))
          fail('UPSTREAM_FAILURE', 'MinerU annotation structure is invalid')
        const rawChildren = Array.isArray(block.content) ? block.content : []
        // DocVortex 0.6.21 admits only the matching visual parent's typed
        // annotation. Refuse unknown text-bearing annotations, never drop them.
        const supportedType = ['image', 'table', 'chart', 'code'].includes(block.type)
          ? `${block.type}_${part}` : null
        if (rawChildren.some(child => typeof child?.type === 'string' &&
            (child.type === part || child.type.endsWith(`_${part}`)) &&
            child.type !== supportedType && containsText(child)))
          fail('UPSTREAM_FAILURE', 'MinerU returned an unsupported text annotation')
        const children = rawChildren
          .map((child, childOrder) => ({ child, childOrder }))
          .filter(({ child }) => child?.type === supportedType)
          // DocVortex structured_content sorts annotations by source index,
          // with absent indexes last and physical position as the tie-breaker.
          .sort((left, right) => {
            const a = left.child.index, b = right.child.index
            if (a == null) return b == null ? left.childOrder - right.childOrder : 1
            if (b == null) return -1
            return a - b || left.childOrder - right.childOrder
          })
        // The pinned structured renderer emits one entry per annotation,
        // including empty text. A missing entry must not silently drop source.
        if (children.length !== entries.length)
          fail('UPSTREAM_FAILURE', 'MinerU annotations are missing from structured content')
        return entries.map((entry, itemIndex) => {
          const { child, childOrder } = children[itemIndex] ?? {}
          if (!child || typeof entry?.content !== 'string' ||
              (Array.isArray(child.bbox) && Array.isArray(entry.bbox) &&
                JSON.stringify(child.bbox) !== JSON.stringify(entry.bbox)))
            fail('UPSTREAM_FAILURE', 'MinerU annotation does not align with MiddleJson')
          if (!entry.content.trim()) return null
          nestedText = true
          return { kind: part === 'caption' ? 'caption' : 'body',
            sourceText: entry.content, translatable: true,
            locator: { ...parentLocator, part, itemIndex, childOrder,
              childType: child.type, ...(child.index === undefined ? {} : { childIndex: child.index }),
              ...(Array.isArray(child.bbox) ? { childBbox: child.bbox } : {}) } }
        }).filter(Boolean)
      }
      if (projectionVersion === 3 && (block.type === 'index' || block.type === 'list')) {
        const before = units.length
        const children = (parent, prefix) => {
          if (!Array.isArray(parent.content) || prefix.length >= 32)
            fail('UPSTREAM_FAILURE', 'MinerU nested structure is invalid')
          for (const [position, child] of parent.content.entries()) {
            const itemPath = [...prefix, position]
            if (child?.type === block.type) { children(child, itemPath); continue }
            if (!(block.type === 'index' ? ['text', 'paragraph_title', 'doc_title'] : ['text', 'ref_text']).includes(child?.type))
              fail('UPSTREAM_FAILURE', 'MinerU nested block is incompatible')
            if (!containsText(child)) continue
            add({ kind: unitKind(child.type), translatable: true, sourceText: '',
              locator: { ...parentLocator, part: 'item', itemPath, childType: child.type,
                ...(child.index === undefined ? {} : { childIndex: child.index }),
                ...(Array.isArray(child.bbox) ? { childBbox: child.bbox } : {}) } })
          }
        }
        children(block, [])
        if (units.length > before) continue
      }
      if (projectionVersion >= 2)
        for (const annotation of annotations('caption', 'captions')) add(annotation)
      add({ kind: unitKind(block.type), sourceText, translatable, locator: { ...parentLocator } })
      if (projectionVersion >= 2)
        for (const annotation of annotations('footnote', 'footnotes')) add(annotation)
    }
  }
  if (slots.size) fail('UPSTREAM_FAILURE', 'MinerU translation slot has no matching block')
  if (!units.length) fail('PRECONDITION_FAILED', 'MinerU found no document blocks. Check for blank or unreadable pages.')
  const resources = files.filter(file => file.path.startsWith('images/')).map(file => ({
    id: file.path, mediaType: mediaType(file.path), contentDigest: file.sha256, version: 'mineru-assets@1',
  }))
  return { format: 'pdf', title: 'PDF document', units, chapters: [], resources,
    sourceBinding: { adapterId: 'mineru', bindingSchemaVersion: BINDING_VERSION,
      engineVersion: ENGINE_VERSION, middleSchema: 'docvortex.middle', middleSchemaVersion: '2.0',
      bundlePath: bundle, files, ...(nestedText || projectionVersion === 3 ? { projectionVersion } : {}) } }
}

export async function verifyMineruBundle(binding, { directory, storePath }) {
  if (binding?.adapterId !== 'mineru' || binding.bindingSchemaVersion !== BINDING_VERSION ||
      binding.engineVersion !== ENGINE_VERSION || typeof directory !== 'string' ||
      typeof storePath !== 'string' || typeof binding.bundlePath !== 'string' ||
      !/^[a-f0-9]{64}$/.test(binding.sourceDigest ?? '') ||
      !Array.isArray(binding.files)) fail('PRECONDITION_FAILED', 'MinerU source binding is incompatible')
  const root = canonicalPath(directory)
  const expected = bundleOf(root, storePath, binding.sourceDigest, binding.parseOptions)
  if (binding.bundlePath !== expected || binding.sourcePath !== join(expected, 'source.pdf'))
    fail('PRECONDITION_FAILED', 'MinerU source binding is outside its owning store')
  let files
  try {
    if (await realpath(root) !== root ||
        await realpath(join(root, 'sources')) !== join(root, 'sources') ||
        await realpath(expected) !== expected)
      fail('PRECONDITION_FAILED', 'MinerU source resources escape their managed directory')
    files = await inventory(expected)
  }
  catch { fail('PRECONDITION_FAILED', 'MinerU source resources are missing') }
  if (JSON.stringify(files) !== JSON.stringify(binding.files))
    fail('PRECONDITION_FAILED', 'MinerU source resources changed')
  return true
}

function mediaType(path) {
  if (/\.png$/i.test(path)) return 'image/png'
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg'
  if (/\.webp$/i.test(path)) return 'image/webp'
  return 'application/octet-stream'
}

async function inventory(root, prefix = '') {
  const files = []
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...await inventory(root, path))
    else if (entry.isFile()) {
      const bytes = await readFile(join(root, path))
      files.push({ path, sha256: sha256(bytes), size: bytes.length })
    } else fail('UPSTREAM_FAILURE', 'MinerU saved an unsupported resource type')
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

export function MinerUSource(ctx, config = {}) {
  const { directory, command = 'python', tier = 'flash', ocrTier, ocrMode = 'auto', timeoutMs = 600_000,
    runner: selectedRunner = runner } = config
  const storePath = ctx.get('ivoraige.storePath')
  if (typeof directory !== 'string' || !directory || typeof storePath !== 'string' || !storePath ||
      (config.storePath !== undefined && (typeof config.storePath !== 'string' || !config.storePath ||
        canonicalPath(config.storePath) !== canonicalPath(storePath))) ||
      typeof command !== 'string' || !command ||
      typeof selectedRunner !== 'string' || !selectedRunner ||
      !['flash', 'standard'].includes(tier) || (ocrTier !== undefined && ocrTier !== 'basic') ||
      !['auto', 'txt', 'ocr'].includes(ocrMode) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    fail('INVALID_ARGUMENT', 'MinerU requires directory, storePath, Python command and supported parse options')
  const requestedRoot = resolve(directory)
  try {
    if (lstatSync(requestedRoot).isSymbolicLink())
      fail('PRECONDITION_FAILED', 'MinerU directory must not be a symlink')
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const root = canonicalPath(directory)
  const status = { state: 'unchecked', message: 'MinerU is checked on first import' }
  const outputStatus = { state: 'unchecked', message: 'MinerU PDF renderer is checked on first replay' }
  const client = ctx.get('ivoraige.sidecarFactory').create({ command, args: [selectedRunner], timeoutMs })
  ctx.effect(() => () => client.close())
  const rebuild = async (frozen, { signal } = {}) => {
    let work, temporary, retainTemporary = false
    try {
      const binding = frozen.sourceBinding
      if (binding?.adapterId !== 'mineru' || binding.middleSchema !== 'docvortex.middle' ||
          binding.middleSchemaVersion !== '2.0' || frozen.document?.sourceAdapterId !== 'mineru')
        fail('PRECONDITION_FAILED', 'MinerU frozen source binding is incompatible')
      await verifyMineruBundle(binding, { directory: root, storePath })
      const originalPdf = async () => {
        const bytes = await readFile(binding.sourcePath)
        if (sha256(bytes) !== binding.sourceDigest)
          fail('PRECONDITION_FAILED', 'MinerU original PDF changed')
        return bytes
      }
      const projectionVersion = Object.hasOwn(binding, 'projectionVersion') ? binding.projectionVersion : 1
      if (![1, 2, 3].includes(projectionVersion))
        fail('PRECONDITION_FAILED', 'MinerU text projection version is unsupported')
      if (frozen.snapshot.contentMode === 'source') return await originalPdf()
      if (!['accepted-translation', 'direct-translation', 'current-translation'].includes(frozen.snapshot.contentMode))
        fail('PRECONDITION_FAILED', 'MinerU snapshot mode is unsupported')
      const middle = JSON.parse(await readFile(join(binding.bundlePath, 'middle_json.json'), 'utf8'))
      const structured = JSON.parse(await readFile(join(binding.bundlePath, 'structured_content.json'), 'utf8'))
      if ((projectionVersion === 3) !== binding.files.some(file => file.path === 'projection.json'))
        fail('PRECONDITION_FAILED', 'MinerU translation projection does not match source')
      const projection = projectionVersion === 3
        ? JSON.parse(await readFile(join(binding.bundlePath, 'projection.json'), 'utf8')) : undefined
      if (projectionVersion === 3 && (!binding.pagePlan || !isDeepStrictEqual(projection.pagePlan, binding.pagePlan)))
        fail('PRECONDITION_FAILED', 'MinerU saved page plan changed')
      const projected = projectStructured(middle, structured, binding.bundlePath, binding.files,
        { projectionVersion, projection })
      if (projected.units.length !== frozen.units.length)
        fail('PRECONDITION_FAILED', 'MinerU frozen units do not match the saved source')
      const replacements = []
      for (let order = 0; order < frozen.units.length; order++) {
        const { unit, decision, text } = frozen.units[order]
        const original = projected.units[order]
        if (unit.order !== order || unit.sourceText !== original.sourceText ||
            unit.translatable !== original.translatable ||
            JSON.stringify(unit.locator) !== JSON.stringify(original.locator))
          fail('PRECONDITION_FAILED', 'MinerU frozen units do not match the saved source')
        if (decision.type === 'revision') {
          if (!unit.translatable || typeof text !== 'string' || !text.trim())
            fail('PRECONDITION_FAILED', 'MinerU frozen translation text is invalid')
          checkedText(binding, unit, text)
          replacements.push({ ...original.locator, sourceText: original.sourceText, text })
        }
      }
      if (!replacements.length) return await originalPdf()
      work = join(root, 'work')
      await mkdir(work, { recursive: true })
      if (await realpath(work) !== work) fail('PRECONDITION_FAILED', 'MinerU work directory must not be a symlink')
      temporary = await mkdtemp(join(work, 'rebuild-'))
      const outputPath = join(temporary, 'output.pdf')
      const result = await client.request('rebuild', { bundlePath: binding.bundlePath,
        files: binding.files, replacements, outputPath, layout: 'original',
        ...(projectionVersion === 3 ? { projectionVersion, rotations: binding.pagePlan?.rotations ?? [] } : {}) }, { signal })
      const bytes = await readFile(outputPath)
      if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')) ||
          result?.sha256 !== sha256(bytes) || result.size !== bytes.length)
        fail('UPSTREAM_FAILURE', 'MinerU PDF renderer returned invalid bytes')
      if (result.warnings !== undefined && (!Array.isArray(result.warnings) ||
          result.warnings.some(code => typeof code !== 'string' || !/^pdf_[a-z0-9_]{1,96}$/.test(code))))
        fail('UPSTREAM_FAILURE', 'MinerU PDF renderer returned invalid diagnostics')
      const warningPages = result.warningPages ?? {}
      if (typeof warningPages !== 'object' || Array.isArray(warningPages) ||
          Object.entries(warningPages).some(([code, indices]) =>
            !result.warnings?.includes(code) || !validPages(indices, middle.pages.length)))
        fail('UPSTREAM_FAILURE', 'MinerU PDF renderer returned invalid diagnostic locations')
      const warnings = result.warnings?.map(code => pageNotice(code, warningPages[code]))
      outputStatus.state = 'ready'; outputStatus.message = 'MinerU PDF replay completed'
      return warnings?.length ? { content: bytes, warnings } : bytes
    } catch (error) {
      retainTemporary = error.details?.terminationFailed === true
      const absent = error.code === 'COMPONENT_MISSING'
      outputStatus.state = absent ? 'unavailable' : 'unchecked'
      const publicMessage = absent ? unavailableMessage(error) ?? 'MinerU PDF renderer or its local runtime is unavailable' :
        'MinerU PDF replay failed'
      outputStatus.message = absent ? publicMessage : 'Last MinerU PDF replay failed; retry or inspect local diagnostics'
      if (error instanceof KernelError) {
        if (signal?.aborted) error.details = { ...error.details, canceled: true }
        throw error
      }
      throw new KernelError(absent ? 'COMPONENT_MISSING' : 'UPSTREAM_FAILURE', publicMessage,
        { ...(error.details?.canceled || error.name === 'AbortError' || signal?.aborted ? { canceled: true } : {}),
          ...(error.details?.terminationFailed ? { terminationFailed: true } : {}) }, { cause: error })
    } finally {
      if (!retainTemporary && temporary && await realpath(work).catch(() => null) === work &&
          await realpath(temporary).catch(() => null) === temporary)
        try { await rm(temporary, { recursive: true, force: true }) }
        catch (cleanupError) {
          if (outputStatus.state === 'ready') outputStatus.message = 'MinerU PDF replay completed; temporary cleanup failed'
          console.error('MinerU PDF temporary cleanup failed', cleanupError)
        }
    }
  }
  const parse = async (file, persist, isReferenced) => {
    const bytes = file.content ?? await readFile(file.path)
    if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
      fail('INVALID_ARGUMENT', 'Input is not a PDF file')
    const sourceDigest = sha256(bytes)
    const work = join(root, 'work')
    await mkdir(root, { recursive: true })
    if (await realpath(root) !== root) fail('PRECONDITION_FAILED', 'MinerU directory must not be a symlink')
    await mkdir(work, { recursive: true })
    if (await realpath(work) !== work) fail('PRECONDITION_FAILED', 'MinerU work directory must not be a symlink')
    const temporary = await mkdtemp(join(work, 'parse-'))
    const saved = join(temporary, 'saved')
    let retainTemporary = false
    try {
      await mkdir(saved)
      const source = join(temporary, 'source.pdf')
      await writeFile(source, bytes)
      const response = await client.request('parse', { path: source,
        options: { outputDir: saved, tier, ocrMode, ...(ocrTier ? { ocrTier } : {}) } },
        { signal: file.signal })
      if (response?.doc?.engineVersion !== ENGINE_VERSION || response.doc.schema !== 'docvortex.middle' ||
          response.doc.schemaVersion !== '2.0') fail('UPSTREAM_FAILURE', 'MinerU response version is incompatible')
      await writeFile(join(saved, 'source.pdf'), bytes)
      const files = await inventory(saved)
      if (!['middle_json.json', 'structured_content.json', 'markdown.md', 'source.pdf']
        .every(path => files.some(file => file.path === path)))
        fail('UPSTREAM_FAILURE', 'MinerU saved result is incomplete')
      const middle = JSON.parse(await readFile(join(saved, 'middle_json.json'), 'utf8'))
      const structured = JSON.parse(await readFile(join(saved, 'structured_content.json'), 'utf8'))
      if (middle?.metadata?.producer?.version !== ENGINE_VERSION)
        fail('UPSTREAM_FAILURE', 'MinerU MiddleJson producer version is incompatible')
      const plan = response.doc.pagePlan
      const parseOptions = { tier, ocrMode, ...(ocrTier ? { ocrTier } : {}),
        ...(plan ? { preparation: plan.tagged?.length || plan.overlap?.length ? 'pages-v3' : 'pages-v2' } : {}),
        ...(plan?.unconfirmed?.length ? { unconfirmed: plan.unconfirmed } : {}),
        ...(plan?.tagged?.length ? { tagged: plan.tagged } : {}),
        ...(plan?.overlap?.length ? { overlap: plan.overlap } : {}) }
      const bundlePath = bundleOf(root, storePath, sourceDigest, parseOptions)
      const version = response.doc.projectionVersion
      if (version !== undefined && version !== 3 || (version === 3) !== files.some(file => file.path === 'projection.json'))
        fail('UPSTREAM_FAILURE', 'MinerU translation projection is incompatible')
      const projection = version === 3 ? JSON.parse(await readFile(join(saved, 'projection.json'), 'utf8')) : undefined
      if (version === 3 ? !plan || !isDeepStrictEqual(plan, projection.pagePlan) : plan !== undefined)
        fail('UPSTREAM_FAILURE', 'MinerU page plan does not match the saved projection')
      const result = projectStructured(middle, structured, bundlePath, files, { projectionVersion: version, projection })
      result.title = file.title ?? (file.path ? basename(file.path) : file.name ?? 'PDF document')
      result.sourceBinding.sourceDigest = sourceDigest
      result.sourceBinding.sourcePath = join(bundlePath, 'source.pdf')
      result.sourceBinding.parseOptions = parseOptions
      if (plan) {
        const checkPages = list => validPages(list, middle.pages.length)
        if (!checkPages(plan.ocr) || !checkPages(plan.uncertain ?? []) ||
            !checkPages(plan.deskewed ?? []) || plan.deskewed?.some(i => !plan.ocr.includes(i)) ||
            !checkPages(plan.unconfirmed ?? []) || plan.unconfirmed?.some(i => plan.ocr.includes(i)) ||
            typeof plan.repaired !== 'boolean' || typeof plan.normalized !== 'boolean' ||
            plan.repaired !== files.some(file => file.path === 'repaired.pdf') ||
            !checkPages(plan.tagged ?? []) || plan.tagged?.some(i => plan.ocr.includes(i)) ||
            !checkPages(plan.overlap ?? []) || plan.overlap?.some(i => plan.ocr.includes(i)) ||
            !checkPages(plan.scripts ?? []) || !Array.isArray(plan.rotations) ||
            plan.rotations.some(pair => !Array.isArray(pair) || pair.length !== 2 || ![0, 90, 180, 270].includes(pair[1])) ||
            !checkPages(plan.rotations.map(pair => pair[0])))
          fail('UPSTREAM_FAILURE', 'MinerU returned an invalid page plan')
        const warnings = []
        const report = (label, indices) => {
          if (indices.length) warnings.push(pageNotice(label, indices))
        }
        if (plan.repaired || plan.normalized) warnings.push('MinerU repaired PDF structure locally, check page count and order')
        report('MinerU could not determine scan orientation', plan.uncertain ?? [])
        report('MinerU adjusted page orientation', plan.rotations.map(pair => pair[0]))
        report('MinerU straightened scanned text, check page edges', plan.deskewed ?? [])
        report('MinerU OCR, check recognition', plan.ocr)
        report('MinerU kept an image with possible text, check these pages', plan.unconfirmed ?? [])
        report('MinerU adjusted tagged figures or columns', plan.tagged ?? [])
        report('MinerU detected possible overlapping columns', plan.overlap ?? [])
        report('MinerU restored script positions, check formulas', plan.scripts ?? [])
        const keptTables = new Set(result.units.filter(unit => !unit.locator.part && !unit.locator.grid &&
          middle.pages[unit.locator.pageIndex].blocks[unit.locator.blockIndex].type === 'table').map(u => u.locator.pageIndex))
        report('MinerU retained original tables, check these pages', [...keptTables])
        const translatedPages = new Set(result.units.filter(unit => unit.translatable).map(unit => unit.locator.pageIndex))
        report('MinerU found no translatable text on pages', middle.pages.map(p => p.page_idx).filter(i => !translatedPages.has(i)))
        if (warnings.length) result.warnings = warnings
        result.sourceBinding.pagePlan = plan
      }
      file.signal?.throwIfAborted()
      await mkdir(dirname(bundlePath), { recursive: true })
      if (await realpath(dirname(bundlePath)) !== dirname(bundlePath))
        fail('PRECONDITION_FAILED', 'MinerU sources directory must not be a symlink')
      let created = false
      try { await rename(saved, bundlePath); created = true }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EACCES', 'EPERM'].includes(error.code) ||
            !(await lstat(bundlePath).then(stat => stat.isDirectory(), () => false))) throw error
        try { await verifyMineruBundle({ ...result.sourceBinding, files }, { directory: root, storePath }) }
        catch (verificationError) {
          throw new KernelError('PRECONDITION_FAILED', 'MinerU existing bundle cannot be reused', {},
            { cause: new AggregateError([error, verificationError], 'MinerU bundle reuse verification failed') })
        }
      }
      status.state = 'ready'; status.message = 'MinerU parse completed'
      try {
        await verifyMineruBundle(result.sourceBinding, { directory: root, storePath })
        return await persist(result)
      }
      catch (error) {
        if (created && !isReferenced(result.sourceBinding.sourcePath) &&
            await realpath(dirname(bundlePath)).catch(() => null) === dirname(bundlePath) &&
            await realpath(bundlePath).catch(() => null) === bundlePath)
          try { await rm(bundlePath, { recursive: true, force: true }) }
          catch (cleanupError) { console.error('MinerU bundle cleanup failed', cleanupError) }
        throw error
      }
    } catch (error) {
      retainTemporary = error.details?.terminationFailed === true
      const reason = error.details?.sidecarData?.reason
      if (error.details?.sidecarCode === -32001 && error.code === 'PRECONDITION_FAILED') {
        if (reason === 'locked') fail('PRECONDITION_FAILED', 'This PDF is locked. Import an unlocked copy.')
        if (reason === 'damaged') fail('PRECONDITION_FAILED', 'PDF recovery could not confirm all pages. Check the original file.')
        if (reason === 'repair-unavailable') fail('COMPONENT_MISSING', 'Damaged PDF recovery requires the optional pikepdf component.')
      }
      const absent = error.code === 'COMPONENT_MISSING'
      status.state = absent ? 'unavailable' : 'unchecked'
      const publicMessage = absent ? unavailableMessage(error) ?? 'MinerU runtime or local assets are unavailable' :
        'MinerU import failed'
      status.message = absent ? publicMessage : 'Last MinerU import failed; retry or inspect local diagnostics'
      if (error instanceof KernelError) {
        if (file.signal?.aborted) error.details = { ...error.details, canceled: true }
        throw error
      }
      const publicError = new KernelError(absent ? 'COMPONENT_MISSING' : 'UPSTREAM_FAILURE',
        publicMessage,
        { ...(error.details?.canceled || error.name === 'AbortError' || file.signal?.aborted ? { canceled: true } : {}),
          ...(error.details?.terminationFailed ? { terminationFailed: true } : {}) }, { cause: error })
      throw publicError
    } finally {
      if (!retainTemporary && await realpath(work).catch(() => null) === work &&
          await realpath(temporary).catch(() => null) === temporary)
        try { await rm(temporary, { recursive: true, force: true }) }
        catch (cleanupError) {
          // Cleanup must not turn an already committed import into failure or
          // hide the original import error. The local log retains diagnostics.
          if (status.state === 'ready') status.message = 'MinerU parse completed; temporary cleanup failed'
          console.error('MinerU temporary cleanup failed', cleanupError)
        }
    }
  }
  ctx.effect(() => ctx.get('ivoraige.parse').register({
    id: 'mineru', version: '0.1.0', bindingSchemaVersion: BINDING_VERSION,
    formats: ['pdf'], inputKinds: ['bytes', 'managed-resource'], cancellable: true,
    importMode: 'queued', status: () => ({ ...status }),
    match: file => file.format !== undefined ? (file.format.toLowerCase() === 'pdf' ? 1 : 0) :
      /\.pdf$/i.test(file.path ?? file.name ?? '') ? 0.9 : 0,
    parse: () => fail('PRECONDITION_FAILED', 'Use document import to retain MinerU resources'),
    import: (file, persist, isReferenced) => parse(file, persist, isReferenced),
    validateTranslation: checkedText,
    recoverCandidate,
    readableText,
  }))
  ctx.effect(() => ctx.get('ivoraige.outputs').register({
    id: 'mineru-pdf', formats: ['pdf'], version: '0.1.0',
    status: () => ({ ...outputStatus }), canRunUnavailable: mode => mode === 'source',
    supports: binding => binding?.adapterId === 'mineru',
    rebuild,
  }))
}
MinerUSource.inject = ['ivoraige.parse', 'ivoraige.outputs', 'ivoraige.sidecarFactory', 'ivoraige.storePath']

export default MinerUSource
