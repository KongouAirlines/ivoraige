// SPDX-License-Identifier: MIT
import React from 'react'
import { useLocale } from './interface-locale.jsx'

// The adapter already verified the grid and owns all decisions about page
// breaks and spans. Only display its literal cells. Never parse embedded HTML.
export function continuedTable({ unit, sourceText, text, readableText, decision, warning }) {
  const { grid, pageIndex, continuations = [], gridLayout, headerSpans } = unit.locator ?? {}
  if (!grid || !Number.isInteger(pageIndex) || !Array.isArray(continuations) ||
      (!continuations.length && !gridLayout) || decision.type === 'missing') return
  const layout = continuations.length ? headerSpans : gridLayout.spans
  if (!Array.isArray(layout)) return
  const cells = value => {
    if (typeof value !== 'string') return
    const lines = value.trim().split(/\r?\n/).map(line => line.trim())
    if (lines.length < 3 || !lines.every(line => line.startsWith('|') && line.endsWith('|'))) return
    const rows = lines.map(line => line.split('|').slice(1, -1).map(cell => cell.trim()))
    if (!rows[1].every(cell => cell === '---')) return
    rows.splice(1, 1)
    return rows
  }
  const source = cells(sourceText ?? unit.sourceText), target = cells(readableText ?? text)
  const headers = continuations[0]?.headers ?? gridLayout?.headers, columns = source?.[0].length
  if (!columns || !target || !Number.isInteger(headers) || headers < 1 || headers >= source.length ||
      source.length * columns > 2500 || source.length !== target.length ||
      [...source, ...target].some(row => row.length !== columns) ||
      continuations.some((part, i) => part?.pageIndex !== pageIndex + i + 1 || part.headers !== headers ||
        !Number.isInteger(part.row) || part.row <= (continuations[i - 1]?.row ?? headers) || part.row > source.length)) return
  const spans = new Map()
  for (const span of layout) {
    if (!Array.isArray(span) || span.length !== 4 || !span.every(Number.isSafeInteger)) return
    const [r, c, rowSpan, colSpan] = span
    if (r < 0 || c < 0 || rowSpan < 1 || colSpan < 1 || r + rowSpan > source.length ||
        ((r < headers || continuations.length) && r + rowSpan > headers) || c + colSpan > columns) return
    for (let y = r; y < r + rowSpan; y++) {
      for (let x = c; x < c + colSpan; x++) {
        const key = y * columns + x
        if (spans.has(key) || (x !== c || y !== r) && (source[y][x] || target[y][x])) return
        spans.set(key, x === c && y === r ? { rowSpan, colSpan } : null)
      }
    }
  }
  // PDF warnings count the header on every page. Bring the indicator back
  // to the one visible copy of that heading or split row.
  const kept = new Set()
  for (const [, p, r, c] of (warning ?? '').matchAll(/(?:P(\d+))?R(\d+)C(\d+)/g)) {
    const part = continuations.find(item => item.pageIndex === Number(p) - 1)
    const offset = part && Number(r) > headers ? part.row - headers - 1 : 0
    kept.add((Number(r) - 1 + offset) * columns + Number(c) - 1)
  }
  const headings = target.slice(0, headers).map(row => row.slice())
  for (const [r, c, , width] of layout) if (r < headers) headings[r].fill(target[r][c], c, c + width)
  const labels = source[0].map((_, c) => headings.map(row => row[c]).filter(Boolean).join(' · '))
  return { source, target, kept, spans, labels, headers, columns, pageIndex, continuations }
}

export function DocumentTable({ table, sourceLang, targetLang }) {
  const { t, number } = useLocale()
  const { source, target, kept, spans, labels, headers, columns, pageIndex, continuations } = table
  const label = !continuations.length ? t('Table on page {page}', { page: number(pageIndex + 1) }) :
    t('Table on pages {first}–{last}', {
    first: number(pageIndex + 1), last: number(continuations.at(-1).pageIndex + 1),
  })
  let page = pageIndex + 1, part = 0
  const rows = source.map((row, r) => {
    const heading = r < headers, Cell = heading ? 'th' : 'td'
    const split = continuations[part]?.row === r + 1
    const pages = split ? number(page) + '–' + number(page + 1) : number(page)
    if (split) { page++; part++ }
    return <tr key={r} className={split ? 'document-table-split' : undefined}>
      {continuations.length > 0 && !r && <th scope="col" rowSpan={headers}>{t('PDF page')}</th>}
      {continuations.length > 0 && !heading && <td className="document-table-page" data-column={t('PDF page')}>{pages}</td>}
      {row.map((original, c) => {
        const key = r * columns + c, span = spans.get(key)
        if (span === null) return null
        const translation = target[r][c], same = original === translation
        return <Cell key={c} {...span} scope={heading ? span?.colSpan > 1 ? 'colgroup' : 'col' : undefined}
          data-column={heading ? undefined : labels[c]} tabIndex={kept.has(key) ? -1 : undefined}
          className={kept.has(key) ? 'document-table-kept' : undefined}>
          <span lang={same ? sourceLang : targetLang}>{translation}</span>
          {!same && <span lang={sourceLang} className="document-table-source">{original}</span>}
          {kept.has(key) && <span className="document-table-note">{t('Original kept')}</span>}
        </Cell>
      })}
    </tr>
  })
  const bodySpans = [...spans].some(([key]) => key >= headers * columns)
  return <div className={'document-table-scroll' + (bodySpans ? ' has-body-spans' : '')} role="region" tabIndex={0} aria-label={label}>
    <table aria-label={label}>
      <thead>{rows.slice(0, headers)}</thead>
      <tbody>{rows.slice(headers)}</tbody>
    </table>
  </div>
}
