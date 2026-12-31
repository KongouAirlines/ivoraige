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
function rejectText(unit, message = 'Keep the original MinerU markers, table cells and numbers') {
  throw new KernelError('PRECONDITION_FAILED', message,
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

const richProjection = version => [3, 4, 5].includes(version)
const tableKey = loc => loc.pageIndex + '/' + loc.blockIndex
const gridText = rows => rows.map(row => '| ' + row.join(' | ') + ' |').join('\n')

function validSpans(spans, rows, depth, width) {
  if (!Array.isArray(spans) || spans.length > depth * width) return false
  const covered = new Set()
  for (const span of spans) {
    if (!Array.isArray(span) || span.length !== 4 || !span.every(Number.isSafeInteger)) return false
    const [r, c, height, size] = span
    if (r < 0 || c < 0 || height < 1 || size < 1 || height + size < 3 || r + height > depth || c + size > width)
      return false
    for (let y = r; y < r + height; y++) {
      for (let x = c; x < c + size; x++) {
        const id = y * width + x
        if (covered.has(id) || (y !== r || x !== c) && rows[y ? y + 1 : 0][x]) return false
        covered.add(id)
      }
    }
  }
  return true
}

// The physical slots stay in the verified bundle. A continued table appears
// once in the editor and in text exports, including each split observation.
function joinTables(units, middle, links) {
  const invalid = () => fail('UPSTREAM_FAILURE', 'MinerU table continuation does not match the source grids')
  if (!Array.isArray(links) || !links.length || links.length >= middle.pages.length) invalid()
  const grids = new Map(units.filter(u => u.locator.grid).map(u => [tableKey(u.locator), u]))
  const owners = new Map()
  let previousPage = -1
  for (const link of links) {
    const { from, to, headers, headerSpans, cells } = link ?? {}
    const first = grids.get(from), next = grids.get(to)
    if (!first || !next || first.locator.pageIndex <= previousPage || owners.has(to) ||
        next.locator.pageIndex !== first.locator.pageIndex + 1 ||
        middle.pages[next.locator.pageIndex].blocks[next.locator.blockIndex].continues_prev !== true ||
        !Number.isSafeInteger(headers) || headers < 1 || !Array.isArray(cells) ||
        cells.some(text => typeof text !== 'string')) invalid()
    previousPage = first.locator.pageIndex
    const head = owners.get(from) ?? first
    if (head.locator.continuations && (head.locator.continuations[0].headers !== headers ||
        !isDeepStrictEqual(head.locator.headerSpans, headerSpans))) invalid()
    const before = middle.pages[first.locator.pageIndex].blocks
    const after = middle.pages[next.locator.pageIndex].blocks
    if (before.findLastIndex(block => block.type === 'table') !== first.locator.blockIndex ||
        after.findIndex(block => block.type === 'table') !== next.locator.blockIndex) invalid()
    const a = gridRows(head, head.sourceText), b = gridRows(next, next.sourceText)
    // Markdown line 1 is the separator, not a physical row.
    const top = headers + 1
    if (Math.min(a.length, b.length) < top + 2 || !cells.length ||
        !isDeepStrictEqual(a.slice(0, top), b.slice(0, top)) ||
        [...a, ...b].some(row => row.length !== cells.length) || a[1].some(cell => cell !== '---') ||
        !validSpans(headerSpans, a, headers, cells.length) ||
        !a.at(-1)[0] || b[top][0] || !b[top].some(Boolean) ||
        !a.at(-2)[0] || !b[top + 1][0] || new Set([a.at(-2)[0], a.at(-1)[0], b[top + 1][0]]).size !== 3) invalid()
    const splits = [], carried = []
    for (const [column, text] of cells.entries()) {
      const left = a.at(-1)[column], right = b[top][column]
      if (!left || !right) {
        if (text !== (left || right)) invalid()
        if (right) carried.push(column)
        continue
      }
      if (text !== left + right && text !== left + ' ' + right &&
          !(left.endsWith('-') && text === left.slice(0, -1) + right)) invalid()
      if (numbers(text)) invalid()
      splits.push({ column, left: left.length, right: right.length })
    }
    const rows = [...a.slice(0, -1), cells, ...b.slice(top + 1)]
    head.sourceText = gridText(rows)
    if (head.sourceText.length > 12000 || (rows.length - 1) * cells.length > 2500) invalid()
    head.locator.headerSpans ??= headerSpans
    const parts = head.locator.continuations ??= []
    parts.push({ ...next.locator, headers, row: a.length - 1, splits, carried })
    owners.set(to, head)
  }
  return units.filter(unit => !unit.locator.grid || !owners.has(tableKey(unit.locator)))
    .map((unit, order) => ({ ...unit, order }))
}

// Prefer a clause or word boundary near the original division. Never cut a
// number, a grapheme or a Latin word to force text onto the second page.
const words = new Intl.Segmenter('und', { granularity: 'word' })
function splitPhrase(text, split) {
  const desired = text.length * split.left / (split.left + split.right)
  // ICU can split a short Chinese word such as 重置 into individual Han
  // characters. Avoid leaving an isolated character on either page.
  const phrase = /\p{Script=Han}/u.test(text) ? /\p{L}.*\p{L}/u : /\p{L}/u
  let best, bestScore = Infinity
  for (const { index, isWordLike } of words.segment(text)) {
    if (!index || !isWordLike) continue
    const a = text.slice(0, index).trimEnd(), b = text.slice(index)
    if (!phrase.test(a) || !phrase.test(b) || /[（「《“(\[]$/u.test(a) ||
        /[\p{L}][-‐’']$/u.test(a)) continue
    const score = Math.abs(index - desired) - (/[.,;!?，。！？；、]$/u.test(a) ? text.length * 0.18 : 0)
    if (score < bestScore) {
      best = [a, b]
      bestScore = score
    }
  }
  return best
}

const splitMessage = 'Reword the split table cell so that both pages can contain complete words.'
function fitsGridCell(unit, i, j, before, after, strict = false) {
  if (before === after) return true
  if (!sameCell(before, after)) return false
  const split = unit.locator.continuations?.find(part => part.row === i)?.splits.find(s => s.column === j)
  if (!split || splitPhrase(after, split)) return true
  if (strict) rejectText(unit, splitMessage)
  return false
}

// Warnings point into the printed PDF, not the deduplicated Markdown rows.
function cellLocations({ pageIndex, continuations }, row, column) {
  const cell = n => 'R' + n + 'C' + (column + 1)
  if (!continuations) return [cell(row)]
  const at = (page, n) => 'P' + (page + 1) + cell(n)
  if (row <= continuations[0].headers)
    return [at(pageIndex, row), ...continuations.map(p => at(p.pageIndex, row))]
  let offset = 0
  for (const part of continuations) {
    if (row < part.row) break
    if (row === part.row) {
      const next = at(part.pageIndex, part.headers + 1)
      if (part.carried.includes(column)) return [next]
      if (part.splits.some(s => s.column === column)) return [at(pageIndex, row - offset), next]
      break
    }
    pageIndex = part.pageIndex
    offset = part.row - part.headers - 1
  }
  return [at(pageIndex, row - offset)]
}

function physicalTables(unit, text, projection) {
  const { continuations, ...head } = unit.locator
  delete head.headerSpans
  const physical = [head, ...continuations]
  const sources = physical.map(loc => projection.items[tableKey(loc)].text)
  const source = gridRows(unit, unit.sourceText)
  let rows = gridRows(unit, text)
  const result = []
  // Peel off continuation pages from the end so earlier row indices remain
  // stable for a table crossing more than one page boundary.
  for (let i = physical.length - 1; i >= 1; i--) {
    const { row, headers, splits, carried, ...locator } = physical[i]
    const left = gridRows(unit, sources[i - 1]).at(-1)
    const right = gridRows(unit, sources[i])[headers + 1]
    for (const [column, value] of rows[row].entries()) {
      if (source[row][column] === value) continue
      if (carried.includes(column)) right[column] = value
      else if (!right[column]) left[column] = value
      else {
        const split = splits.find(s => s.column === column)
        const pair = split && splitPhrase(value, split)
        if (!pair) rejectText(unit, splitMessage)
        left[column] = pair[0]
        right[column] = pair[1]
      }
    }
    result.push({ ...locator, sourceText: sources[i],
      text: gridText([...rows.slice(0, headers + 1), right, ...rows.slice(row + 1)]) })
    rows = [...rows.slice(0, row), left]
  }
  result.push({ ...head, sourceText: sources[0], text: gridText(rows) })
  return result.reverse()
}

// A generated measurement must retain the unit as well as its value. This
// additional guard does not reinterpret existing or manually edited drafts.
const measurement = /^[+−-]?\d+(?:[.,]\d+)*\s*([a-zA-Zµμ°%‰Ω]+(?:[·/][a-zA-Zµμ°%‰Ω]+)*[²³]?)$/u
const anchor = value => cellDate(value)?.join('-') ?? value
function recoverCandidate(binding, unit, text) {
  if (!richProjection(binding?.projectionVersion) || !unit.locator.grid) return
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
      if (fitsGridCell(unit, i, j, before, after) && (!symbol || symbol === measurement.exec(after)?.[1])) {
        changed = true
        continue
      }
      translated[i][j] = before
      kept.push(...cellLocations(unit.locator, i || 1, j))
    }
  }
  if ([...displaced].some(value => replacements.has(value))) rejectText(unit)
  if (!kept.length) return
  if (!changed) rejectText(unit)
  const locations = kept.slice(0, 20).join(', ') + (kept.length > 20 ? ' … (' + kept.length + ')' : '')
  return {
    text: gridText(translated),
    warning: 'Table cells kept the original text: ' + locations,
  }
}
function attachGrid(unit, slot) {
  const { headers, spans } = slot.layout ?? {}
  const rows = gridRows(unit, slot.text)
  const width = rows[0].length
  if (!Number.isInteger(headers) || headers < 1 || headers >= rows.length || rows.length < 2 ||
      rows.some(row => row.length !== width) || rows[1].some(s => s !== '---') ||
      (rows.length - 1) * width > 2500 || !validSpans(spans, rows, rows.length - 1, width) ||
      spans.some(([r, , h]) => r < headers && r + h > headers))
    fail('UPSTREAM_FAILURE', 'MinerU table spans are invalid')
  unit.locator.gridLayout = { headers, spans }
}

function addFigureLabels(units, block, parent, labels) {
  const bad = () => fail('UPSTREAM_FAILURE', 'MinerU figure label does not align with its image')
  if (!['image', 'chart'].includes(block.type) || !Array.isArray(block.content)) return
  for (const [childOrder, child] of block.content.entries()) {
    const key = tableKey(parent) + '/' + childOrder
    if (!labels.has(key)) continue
    const group = labels.get(key)
    labels.delete(key)
    const rectangle = box => Array.isArray(box) && box.length === 4 &&
      box.every(n => Number.isFinite(n) && n >= 0 && n <= 1) && box[0] < box[2] && box[1] < box[3]
    if (child.type !== block.type + '_body' || !child.image_path || !rectangle(child.bbox) ||
        !Array.isArray(group) || !group.length || group.length > 60) bad()
    const [x, y, r, b] = child.bbox
    const seen = []
    for (const [itemIndex, label] of group.entries()) {
      const { text, box, fill } = label ?? {}
      if (!rectangle(box) || typeof text !== 'string' || !text.trim() || text.length > 144 ||
          /[\n\r]/.test(text) || tokens(text).length || !Array.isArray(fill) || fill.length !== 3 ||
          !fill.every(c => Number.isInteger(c) && c >= 170 && c <= 255) ||
          seen.some(a => a[0] < box[2] && a[2] > box[0] && a[1] < box[3] && a[3] > box[1])) bad()
      seen.push(box)
      const childBbox = [x + (r - x) * box[0], y + (b - y) * box[1], x + (r - x) * box[2], y + (b - y) * box[3]]
      units.push({ order: units.length, kind: 'caption', sourceText: text, translatable: true,
        locator: { ...parent, part: 'label', childOrder, itemIndex, childBbox } })
    }
  }
}

// A single revision covers the sentence. Its protected break must keep
// nonempty content for each physical page, even after a manual edit.
function joinPassages(units, middle, links) {
  const index = new Map(units.filter(u => !u.locator.part && u.translatable && !u.locator.markers &&
    !u.locator.grid && u.kind === 'body').map(u => [tableKey(u.locator), u]))
  const consumed = new Set(), tails = new Set()
  for (const pair of links) {
    const a = index.get(pair?.from), b = index.get(pair?.to)
    const edge = (unit, start) => {
      const blocks = middle.pages[unit.locator.pageIndex].blocks
      const prose = row => !['page_number', 'header', 'footer', 'page_footnote'].includes(row.type)
      return unit.locator.blockIndex === (start ? blocks.findIndex(prose) : blocks.findLastIndex(prose)) &&
        blocks[unit.locator.blockIndex].type === 'text'
    }
    if (!a || !b || !a.locator.bbox || !b.locator.bbox || a.locator.pageIndex + 1 !== b.locator.pageIndex || !edge(a, false) || !edge(b, true) ||
        consumed.has(a) || consumed.has(b) || a.locator.bbox[3] < 0.78 || b.locator.bbox[1] > 0.18)
      fail('UPSTREAM_FAILURE', 'MinerU prose continuation does not match the source')
    consumed.add(a)
    consumed.add(b)
    tails.add(b)
    a.locator.nextPage = b.locator
    a.locator.markers = [['<f0>', ' ']]
    a.sourceText = a.sourceText.trimEnd() + '<f0>' + b.sourceText.trimStart()
  }
  return units.filter(u => !tails.has(u)).map((u, order) => ({ ...u, order }))
}

function checkedText(binding, unit, text) {
  if (!richProjection(binding?.projectionVersion)) return text
  const { markers, grid } = unit.locator
  const reject = () => rejectText(unit)
  if (unit.locator.nextPage && text.split('<f0>').some(part => !part.trim())) reject()
  if (unit.locator.part === 'label') {
    const values = value => (value.match(/[+−-]?\p{Nd}+(?:[.,]\p{Nd}+)?%?/gu) ?? []).join(' ')
    if (text.length > 288 || /[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/.test(text) ||
        values(text) !== values(unit.sourceText)) reject()
  }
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
    if (source.some((row, i) => row.some((cell, j) => !fitsGridCell(unit, i, j, cell, translated[i][j], true)))) reject()
  }
  return text
}
function readableText(binding, unit, text) {
  if (!richProjection(binding.projectionVersion)) return text
  const { markers, affixes } = unit.locator
  if (unit.locator.nextPage) return text.replace(/\s*<f0>\s*/g, (match, offset) =>
    /\p{Script=Han}$/u.test(text.slice(0, offset)) && /^\p{Script=Han}/u.test(text.slice(offset + match.length)) ? '' : ' ')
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
  if (![1, 2, 3, 4, 5].includes(projectionVersion))
    fail('PRECONDITION_FAILED', 'MinerU text projection version is unsupported')
  if (middle?.schema !== 'docvortex.middle' || middle.schema_version !== '2.0' ||
      !Array.isArray(middle.pages) || !Array.isArray(structured?.pages))
    fail('UPSTREAM_FAILURE', 'MinerU returned an unsupported document structure')
  if (richProjection(projectionVersion) && (projection?.version !== projectionVersion || !projection.items ||
      typeof projection.items !== 'object' || Array.isArray(projection.items)))
    fail('UPSTREAM_FAILURE', 'MinerU translation projection is missing')
  if (projectionVersion === 3 && projection.tableJoins !== undefined)
    fail('UPSTREAM_FAILURE', 'MinerU table continuation requires projection 4')
  if (projectionVersion === 5 && (!projection.figureLabels || typeof projection.figureLabels !== 'object' ||
      Array.isArray(projection.figureLabels) || !Array.isArray(projection.tableJoins) || !Array.isArray(projection.textJoins)))
    fail('UPSTREAM_FAILURE', 'MinerU layout projection is missing')
  if (projectionVersion !== 5 && (projection?.figureLabels !== undefined || projection?.textJoins !== undefined))
    fail('UPSTREAM_FAILURE', 'MinerU layout requires projection 5')
  const labels = new Map(Object.entries(projection?.figureLabels ?? {}))
  const slots = new Map(richProjection(projectionVersion) ? Object.entries(projection.items) : [])
  let units = []
  const add = unit => {
    if (richProjection(projectionVersion)) {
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
        if (slot.grid && projectionVersion === 5) attachGrid(unit, slot)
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
    if ((richProjection(projectionVersion) && pageIndex !== visited.size) ||
        !Number.isSafeInteger(pageIndex) || pageIndex < 0 || visited.has(pageIndex) || !Array.isArray(blocks) ||
        !view || !Array.isArray(view.blocks) || view.blocks.length !== blocks.length)
      fail('UPSTREAM_FAILURE', 'MinerU structured pages do not align with MiddleJson')
    visited.add(pageIndex)
    const order = [...blocks.keys()]
    // OCR can return a full-width bottom note before the page title.
    // Move only explicit notes. Keep source locators and column order intact.
    if (richProjection(projectionVersion) && ['text', 'page_footnote'].includes(blocks[0]?.type) &&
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
      if (richProjection(projectionVersion) && (block.type === 'index' || block.type === 'list')) {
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
      if (labels.size) addFigureLabels(units, block, parentLocator, labels)
      if (projectionVersion >= 2)
        for (const annotation of annotations('footnote', 'footnotes')) add(annotation)
    }
  }
  if (slots.size) fail('UPSTREAM_FAILURE', 'MinerU translation slot has no matching block')
  if (labels.size) fail('UPSTREAM_FAILURE', 'MinerU label has no image')
  if (projectionVersion === 4 || (projectionVersion === 5 && projection.tableJoins.length))
    units = joinTables(units, middle, projection.tableJoins)
  if (projectionVersion === 5 && projection.textJoins.length)
    units = joinPassages(units, middle, projection.textJoins)
  if (!units.length) fail('PRECONDITION_FAILED', 'MinerU found no document blocks. Check for blank or unreadable pages.')
  const resources = files.filter(file => file.path.startsWith('images/')).map(file => ({
    id: file.path, mediaType: mediaType(file.path), contentDigest: file.sha256, version: 'mineru-assets@1',
  }))
  return { format: 'pdf', title: 'PDF document', units, chapters: [], resources,
    sourceBinding: { adapterId: 'mineru', bindingSchemaVersion: BINDING_VERSION,
      engineVersion: ENGINE_VERSION, middleSchema: 'docvortex.middle', middleSchemaVersion: '2.0',
      bundlePath: bundle, files, ...(nestedText || richProjection(projectionVersion) ? { projectionVersion } : {}) } }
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

function reviewSource(binding, units, coverage) {
  const positions = new Map(), issues = [], plan = binding.pagePlan ?? {}
  const deskewed = new Set(plan.deskewed)
  let pageCount = coverage?.pageCount ?? 0
  const position = loc => {
    const page = loc.pageIndex + 1
    pageCount = Math.max(pageCount, page)
    const box = loc.childBbox ?? loc.bbox
    // A deskewed capture is not an exact rectangle on the original scan.
    const exact = !deskewed.has(loc.pageIndex) && Array.isArray(box) && box.length === 4 &&
      box.every(n => Number.isFinite(n) && n >= 0 && n <= 1) &&
      box[2] - box[0] >= 0.005 && box[3] - box[1] >= 0.005
    return { page, ...(exact ? { region: box } : {}) }
  }
  for (const unit of units) {
    const loc = unit.locator
    const place = position(loc)
    if (loc.continuations) place.more = loc.continuations.map(position)
    if (loc.nextPage) place.more = [position(loc.nextPage)]
    if (loc.part === 'label') issues.push({ unitId: unit.id, codes: ['figure-label'] })
    positions.set(unit.id, place)
    if (unit.translatable || loc.part) continue
    if (unit.sourceText === '[table]') issues.push({ unitId: unit.id, codes: ['table-image'] })
    else if (/^\[(?:image|chart|figure)\]$/.test(unit.sourceText))
      issues.push({ unitId: unit.id, codes: ['image'] })
  }
  for (const [key, code] of [['uncertain', 'orientation'], ['unconfirmed', 'image-text'],
    ['overlap', 'columns'], ['ocr', 'ocr'], ['recoveredTables', 'recovered-table'],
    ['layoutSkipped', 'image-text'], ['readingOrder', 'columns']]) {
    for (const index of plan[key] ?? []) {
      pageCount = Math.max(pageCount, index + 1)
      issues.push({ page: index + 1, codes: [code] })
    }
  }
  for (const index of coverage?.pagesWithoutText ?? []) issues.push({ page: index + 1, codes: ['no-text'] })
  return { pageCount, positions, issues }
}

export function MinerUSource(ctx, config = {}) {
  const { directory: configured, command = 'python', args = [], modelDirs = {}, deliveryId,
    tier = 'flash', ocrTier, ocrMode = 'auto', timeoutMs = 600_000,
    runner: selectedRunner = runner } = config
  const storePath = ctx.get('ivoraige.storePath')
  if ((deliveryId === undefined && (typeof configured !== 'string' || !configured)) ||
      (deliveryId !== undefined && (typeof deliveryId !== 'string' || !/^[a-f0-9]{64}$/.test(deliveryId))) ||
      typeof storePath !== 'string' || !storePath ||
      (config.storePath !== undefined && (typeof config.storePath !== 'string' || !config.storePath ||
        canonicalPath(config.storePath) !== canonicalPath(storePath))) ||
      typeof command !== 'string' || !command ||
      !Array.isArray(args) || args.some(arg => typeof arg !== 'string') ||
      !modelDirs || typeof modelDirs !== 'object' || Array.isArray(modelDirs) ||
      typeof selectedRunner !== 'string' || !selectedRunner ||
      !['flash', 'standard'].includes(tier) || (ocrTier !== undefined && ocrTier !== 'basic') ||
      !['auto', 'txt', 'ocr'].includes(ocrMode) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    fail('INVALID_ARGUMENT', 'MinerU requires directory, storePath, Python command and supported parse options')
  const directory = deliveryId === undefined ? configured : join(dirname(storePath), 'mineru')
  const requestedRoot = resolve(directory)
  try {
    if (lstatSync(requestedRoot).isSymbolicLink())
      fail('PRECONDITION_FAILED', 'MinerU directory must not be a symlink')
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const root = canonicalPath(directory)
  const status = { state: 'unchecked', message: 'MinerU is checked on first import' }
  const outputStatus = { state: 'unchecked', message: 'MinerU PDF renderer is checked on first replay' }
  const client = ctx.get('ivoraige.sidecarFactory').create({ command, args: [...args, selectedRunner], modelDirs, timeoutMs })
  ctx.effect(() => () => client.close())
  const probe = async () => {
    try {
      const capabilities = await client.probe()
      if (!['parse', 'rebuild'].every(key => capabilities?.[key]?.includes('pdf')))
        fail('COMPONENT_MISSING', 'MinerU runtime must support PDF import and replay')
      Object.assign(status, { state: 'ready', message: 'MinerU runtime is ready', engineVersion: ENGINE_VERSION })
    } catch {
      Object.assign(status, { state: 'unavailable', message: 'Check the MinerU runtime and local models or reinstall the plugin' })
    }
  }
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
      if (![1, 2, 3, 4, 5].includes(projectionVersion))
        fail('PRECONDITION_FAILED', 'MinerU text projection version is unsupported')
      if (frozen.snapshot.contentMode === 'source') return await originalPdf()
      if (binding.deliveryId !== deliveryId)
        fail('PRECONDITION_FAILED', 'MinerU translated replay requires the original plugin and runtime package')
      if (!['accepted-translation', 'direct-translation', 'current-translation'].includes(frozen.snapshot.contentMode))
        fail('PRECONDITION_FAILED', 'MinerU snapshot mode is unsupported')
      const middle = JSON.parse(await readFile(join(binding.bundlePath, 'middle_json.json'), 'utf8'))
      const structured = JSON.parse(await readFile(join(binding.bundlePath, 'structured_content.json'), 'utf8'))
      if (richProjection(projectionVersion) !== binding.files.some(file => file.path === 'projection.json'))
        fail('PRECONDITION_FAILED', 'MinerU translation projection does not match source')
      const projection = richProjection(projectionVersion)
        ? JSON.parse(await readFile(join(binding.bundlePath, 'projection.json'), 'utf8')) : undefined
      if (richProjection(projectionVersion) && (!binding.pagePlan || !isDeepStrictEqual(projection.pagePlan, binding.pagePlan)))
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
          if (original.locator.nextPage) {
            const { nextPage, markers, ...first } = original.locator
            const [a, b] = text.split('<f0>')
            replacements.push({ ...first, sourceText: projection.items[tableKey(first)].text, text: a.trimEnd() },
              { ...nextPage, sourceText: projection.items[tableKey(nextPage)].text, text: b.trimStart() })
          } else if (original.locator.continuations) replacements.push(...physicalTables(original, text, projection))
          else replacements.push({ ...original.locator, sourceText: original.sourceText, text })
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
        ...(richProjection(projectionVersion) ? { projectionVersion, rotations: binding.pagePlan?.rotations ?? [] } : {}) }, { signal })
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
      const version = response.doc.projectionVersion
      const parseOptions = { tier, ocrMode, ...(ocrTier ? { ocrTier } : {}),
        ...(plan ? { preparation: plan.tagged?.length || plan.overlap?.length ? 'pages-v3' : 'pages-v2' } : {}),
        ...(plan?.unconfirmed?.length ? { unconfirmed: plan.unconfirmed } : {}),
        ...(plan?.tagged?.length ? { tagged: plan.tagged } : {}),
        ...(plan?.overlap?.length ? { overlap: plan.overlap } : {}) }
      if (version === 4) parseOptions.tableProjection = 4
      if (version === 5) parseOptions.layoutProjection = 5
      // A recovered equation changes the source units. Keep earlier title
      // captures and image-only fallbacks independently replayable.
      if (plan?.nativeFormulas?.length)
        parseOptions.nativeMath = files.find(file => file.path === 'middle_json.json').sha256
      const bundlePath = bundleOf(root, storePath, sourceDigest, parseOptions)
      if (version !== undefined && !richProjection(version) || richProjection(version) !== files.some(file => file.path === 'projection.json'))
        fail('UPSTREAM_FAILURE', 'MinerU translation projection is incompatible')
      const projection = richProjection(version) ? JSON.parse(await readFile(join(saved, 'projection.json'), 'utf8')) : undefined
      if (richProjection(version) ? !plan || !isDeepStrictEqual(plan, projection.pagePlan) : plan !== undefined)
        fail('UPSTREAM_FAILURE', 'MinerU page plan does not match the saved projection')
      const result = projectStructured(middle, structured, bundlePath, files, { projectionVersion: version, projection })
      result.title = file.title ?? (file.path ? basename(file.path) : file.name ?? 'PDF document')
      result.sourceBinding.sourceDigest = sourceDigest
      result.sourceBinding.sourcePath = join(bundlePath, 'source.pdf')
      result.sourceBinding.parseOptions = parseOptions
      if (deliveryId) result.sourceBinding.deliveryId = deliveryId
      if (plan) {
        const checkPages = list => validPages(list, middle.pages.length)
        if (!checkPages(plan.ocr) || !checkPages(plan.uncertain ?? []) ||
            !checkPages(plan.deskewed ?? []) || plan.deskewed?.some(i => !plan.ocr.includes(i)) ||
            !checkPages(plan.unconfirmed ?? []) || plan.unconfirmed?.some(i => plan.ocr.includes(i)) ||
            typeof plan.repaired !== 'boolean' || typeof plan.normalized !== 'boolean' ||
            plan.repaired !== files.some(file => file.path === 'repaired.pdf') ||
            !checkPages(plan.tagged ?? []) || plan.tagged?.some(i => plan.ocr.includes(i)) ||
            !checkPages(plan.overlap ?? []) || plan.overlap?.some(i => plan.ocr.includes(i)) ||
            (plan.nativeFormulas !== undefined && (version !== 5 || !Array.isArray(plan.nativeFormulas))) ||
            !checkPages(plan.recoveredTables ?? []) || plan.recoveredTables?.some(i => !plan.ocr.includes(i)) ||
            !checkPages(plan.readingOrder ?? []) || !checkPages(plan.layoutSkipped ?? []) ||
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
        if (plan.nativeFormulas?.length) {
          const views = new Map(structured.pages.map(page => [page.page_idx, page.blocks]))
          const assets = new Set(files.map(file => file.path))
          const positions = new Set(), recovered = new Set(), images = new Set()
          for (const pair of plan.nativeFormulas) {
            if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(i => Number.isSafeInteger(i) && i >= 0))
              fail('UPSTREAM_FAILURE', 'MinerU native equation position is invalid')
            const [page, pos] = pair
            const key = pair.join('/')
            const block = middle.pages[page]?.blocks?.[pos]
            const view = views.get(page)?.[pos]
            if (positions.has(key) || plan.ocr.includes(page) || block?.type !== 'equation' ||
                typeof block.content !== 'string' || block.content !== view?.content ||
                typeof block.image_path !== 'string' || !block.image_path.startsWith('images/') ||
                !assets.has(block.image_path) || block.image_path !== view.image_source)
              fail('UPSTREAM_FAILURE', 'MinerU native equation does not match its source crop')
            positions.add(key)
            if (block.content) recovered.add(page)
            else images.add(page)
          }
          report('MinerU recovered equations, check exponents', [...recovered])
          report('MinerU kept formula images without a reliable transcription', [...images])
        }
        report('MinerU recovered scanned columns, check values', plan.recoveredTables ?? [])
        report('MinerU adjusted column order', plan.readingOrder ?? [])
        report('Some visual regions could not be checked', plan.layoutSkipped ?? [])
        report('MinerU recognized figure labels, check the original', [...new Set(result.units
          .filter(u => u.locator.part === 'label').map(u => u.locator.pageIndex))])
        const keptTables = new Set(result.units.filter(unit => !unit.locator.part && !unit.locator.grid &&
          middle.pages[unit.locator.pageIndex].blocks[unit.locator.blockIndex].type === 'table').map(u => u.locator.pageIndex))
        report('MinerU retained original tables, check these pages', [...keptTables])
        const translatedPages = new Set(result.units.filter(unit => unit.translatable).map(unit => unit.locator.pageIndex))
        for (const unit of result.units) {
          if (unit.locator.nextPage) translatedPages.add(unit.locator.nextPage.pageIndex)
          for (const page of unit.locator.continuations ?? []) translatedPages.add(page.pageIndex)
        }
        const pagesWithoutText = middle.pages.map(p => p.page_idx).filter(i => !translatedPages.has(i))
        result.sourceCoverage = { pageCount: middle.pages.length, pagesWithoutText }
        report('MinerU found no translatable text on pages', pagesWithoutText)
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
    ...(deliveryId && { probe }),
    match: file => file.format !== undefined ? (file.format.toLowerCase() === 'pdf' ? 1 : 0) :
      /\.pdf$/i.test(file.path ?? file.name ?? '') ? 0.9 : 0,
    parse: () => fail('PRECONDITION_FAILED', 'Use document import to retain MinerU resources'),
    import: (file, persist, isReferenced) => parse(file, persist, isReferenced),
    reviewSource,
    async inspectSourcePage(binding, { page, region, signal }) {
      await verifyMineruBundle(binding, { directory: root, storePath })
      const path = binding.pagePlan?.repaired ? 'repaired.pdf' : 'source.pdf'
      const file = binding.files.find(row => row.path === path)
      if (!file || path === 'source.pdf' && file.sha256 !== binding.sourceDigest)
        fail('PRECONDITION_FAILED', 'MinerU source file does not match the saved document')
      const rotation = binding.pagePlan?.rotations?.find(([i]) => i === page - 1)?.[1]
      const result = await client.request('inspectPage', {
        path: join(binding.bundlePath, path), sha256: file.sha256, page, rotation, region,
      }, { signal })
      if (typeof result?.png !== 'string' || result.png.length > 8_000_000 ||
          !result.png.startsWith('iVBORw0KGgo') || ![result.width, result.height].every(
            n => Number.isSafeInteger(n) && n > 0 && n <= 1350) ||
          (region ? typeof result.text !== 'string' || result.text.length > 32768 : result.text !== undefined))
        fail('UPSTREAM_FAILURE', 'MinerU page preview is invalid')
      const png = Buffer.from(result.png, 'base64')
      if (png.length < 33 || png.toString('base64') !== result.png || png.toString('ascii', 12, 16) !== 'IHDR' ||
          png.readUInt32BE(16) !== result.width || png.readUInt32BE(20) !== result.height)
        fail('UPSTREAM_FAILURE', 'MinerU page preview is invalid')
      return { png: result.png, width: result.width, height: result.height, ...(region ? { text: result.text } : {}) }
    },
    validateTranslation: checkedText,
    recoverCandidate,
    readableText,
  }))
  ctx.effect(() => ctx.get('ivoraige.outputs').register({
    id: 'mineru-pdf', formats: ['pdf'], version: '0.1.0',
    status: () => ({ ...outputStatus }), canRunUnavailable: mode => mode === 'source',
    supports: binding => binding?.adapterId === 'mineru',
    validateExport: ({ contentMode, binding }) => {
      if (contentMode !== 'source' && binding?.deliveryId !== deliveryId)
        fail('PRECONDITION_FAILED', 'MinerU translated replay requires the original plugin and runtime package')
    },
    rebuild,
  }))
}
MinerUSource.inject = ['ivoraige.parse', 'ivoraige.outputs', 'ivoraige.sidecarFactory', 'ivoraige.storePath']

export default MinerUSource
