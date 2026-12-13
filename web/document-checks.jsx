// SPDX-License-Identifier: MIT
import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { Button, ErrorBox, Select, useRemote } from './ui.jsx'
import './document-checks.css'

const labels = {
  number: 'Number, sign or precision', unit: 'Unit or percentage', 'source-text': 'Possible untranslated text',
  formula: 'Formula or symbol', outdated: 'Changed context or terms', preserved: 'Original value retained',
  failed: 'Failed translation', missing: 'Missing translation', 'image-text': 'Possible text in image',
  'no-text': 'No text recognized', image: 'Image to check', 'table-image': 'Original table image',
  orientation: 'Page orientation', columns: 'Column order', ocr: 'Scanned text',
  'figure-label': 'Recognized figure label', 'recovered-table': 'Recovered table columns',
}
const post = (name, body) => api('/operations/' + name, { method: 'POST', body, timeout: 120000 })
const valid = box => box && box[2] - box[0] >= 0.005 && box[3] - box[1] >= 0.005
const clamp = n => Math.min(1, Math.max(0, n))
function point(event) {
  const bounds = event.currentTarget.getBoundingClientRect()
  return [clamp((event.clientX - bounds.left) / bounds.width), clamp((event.clientY - bounds.top) / bounds.height)]
}

function SourcePage({ document, place, max, disabled, onPage, read, reading, reset }) {
  const { t, number } = useLocale()
  const { page, region } = place
  const [box, setBox] = useState(region)
  const [zoom, setZoom] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const start = useRef(null)
  const preview = useRemote(() => post('inspectSourcePage', { ...document, page }), [page, attempt])
  const change = selection => { reset(); setBox(selection) }
  function move(event) {
    if (!start.current || disabled || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const [x, y] = point(event), [x0, y0] = start.current
    change([Math.min(x, x0), Math.min(y, y0), Math.max(x, x0), Math.max(y, y0)])
  }
  return <div className="check-original">
    <div className="check-tools">
      <strong>{t('Original PDF')} · {t('Page {number}', { number: number(page) })}</strong>
      <Button variant="quiet" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>{t('Previous page')}</Button>
      <Button variant="quiet" disabled={disabled || page >= max} onClick={() => onPage(page + 1)}>{t('Next page')}</Button>
      <Button variant="quiet" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>{t(zoom ? 'Fit page' : 'Enlarge')}</Button>
    </div>
    <ErrorBox message={preview.error} onRetry={() => setAttempt(n => n + 1)} />
    {preview.loading && <p role="status">{t('Opening original page…')}</p>}
    {preview.value && <>
      <div className="check-viewport">
        <div className={'check-page' + (zoom ? ' enlarged' : '')}
          onPointerDown={e => {
            if (disabled || e.button !== 0 || !e.isPrimary) return
            e.currentTarget.setPointerCapture(e.pointerId)
            start.current = point(e)
          }} onPointerMove={move} onPointerUp={e => { move(e); start.current = null }}
          onPointerCancel={() => { start.current = null; change(region) }}>
          <img alt={t('Original PDF, page {page}', { page: number(page) })} draggable={false}
            width={preview.value.width} height={preview.value.height} src={'data:image/png;base64,' + preview.value.png} />
          {valid(box) && <span className="check-region" style={{ left: box[0] * 100 + '%', top: box[1] * 100 + '%',
            width: (box[2] - box[0]) * 100 + '%', height: (box[3] - box[1]) * 100 + '%' }} />}
        </div>
      </div>
      <div className="check-tools">
        <Button variant="secondary" busy={reading} disabled={disabled || !valid(box)} onClick={() => read(box)}>
          {t('Recognize selection')}
        </Button>
        {region && <Button variant="quiet" disabled={disabled} onClick={() => change(region)}>{t('Reset area')}</Button>}
        <span className="hint">{t('Drag to select just the text you need. Recognition runs locally.')}</span>
      </div>
      <details className="check-coordinates">
        <summary>{t('Set area by percentage')}</summary>
        <div className="check-tools">
          {['Left edge', 'Top edge', 'Right edge', 'Bottom edge'].map((label, index) =>
            <label key={label}>{t(label)}
              <input type="number" data-ui="input" min="0" max="100" step="0.1" disabled={disabled}
                value={Math.round((box ?? [0, 0, 1, 1])[index] * 1000) / 10}
                onChange={e => change((box ?? [0, 0, 1, 1]).with(index, clamp(Number(e.target.value) / 100)))} />
            </label>)}
        </div>
      </details>
    </>}
  </div>
}

function IssueDetail({ item, canInspect, pageCount, canSuggest, modelRef, canSave, disabled, onSaved,
  targetLang, sourceLang, projectId, docId, onLocate }) {
  const { t, number } = useLocale()
  const [location, setLocation] = useState(null)
  const [reading, setReading] = useState(null)
  const [proposal, setProposal] = useState('')
  const [doing, setDoing] = useState('')
  const [error, setError] = useState(null)
  const current = useRef(true)
  const inFlight = useRef(false)
  useEffect(() => { current.current = true; return () => { current.current = false } }, [])
  const document = { projectId, docId }
  const { unitId, baseRevisionId, basisKey, order, translatable } = item
  const selection = { ...document, targetLang, unitId, baseRevisionId, basisKey }
  const locked = disabled || !!doing
  const places = [item, ...(item.more ?? [])]
  const place = location ?? item
  const reset = () => { setReading(null); setError(null); setProposal('') }
  const setPage = page => { reset(); setLocation(places.find(p => p.page === page) ?? { page }) }
  async function run(action, body, done) {
    if (inFlight.current || locked) return
    inFlight.current = true
    setDoing(action); setError(null)
    try {
      const data = await post(action, body)
      if (current.current) done(data)
    } catch (failure) { if (current.current) setError(failure) }
    finally { inFlight.current = false; if (current.current) setDoing('') }
  }
  const suggest = text => run('suggestSegmentTranslation',
    { ...selection, modelRef, ...(text ? { reading: text } : {}) }, data => setProposal(data.text))
  return <div className={'check-detail' + (canInspect && item.page ? ' has-original' : '')}>
    <div className="check-comparison">
      <div className="check-tools">
        {unitId && <strong>{t('Segment {number}', { number: number(order + 1) })}</strong>}
        {unitId && <Button variant="quiet" disabled={locked} onClick={() => onLocate(unitId)}>{t('Find in draft')}</Button>}
        {places.length > 1 && places.map(p => <Button key={p.page} variant="quiet" aria-pressed={p.page === place.page}
          disabled={locked} onClick={() => setPage(p.page)}>{t('Page {number}', { number: number(p.page) })}</Button>)}
      </div>
      {item.excerpt && translatable && <><span className="hint">{t('Source')}</span><p lang={sourceLang}>{item.excerpt}</p></>}
      {item.values && <div className="check-values">{t('Check values')}　<bdi>{item.values.source || '—'}</bdi> → <bdi>{item.values.target || '—'}</bdi></div>}
      {item.translation && <><span className="hint">{t('Current translation')}</span><p lang={targetLang}>{item.translation}</p></>}
      {reading !== null && <div role="status" className="check-reading">
        <span className="hint">{t('Recognized selection')}</span>
        <p lang={sourceLang}>{reading || t('No text recognized')}</p>
      </div>}
      {translatable && <div className="check-tools">
        {canSuggest ? <Button variant="secondary" busy={doing === 'suggestSegmentTranslation'} disabled={locked}
          onClick={() => suggest()}>{t('Retranslate this segment')}</Button> :
          <span className="hint">{t('Select a translation service first')}</span>}
        {canSuggest && reading && <Button variant="secondary" disabled={locked} onClick={() => suggest(reading)}>
          {t('Use selection as the complete source')}
        </Button>}
        <span className="hint">{t('A suggestion uses the selected model. Your draft stays unchanged until you save.')}</span>
      </div>}
      {proposal && <div className="check-proposal">
        <strong>{t('Suggested translation')}</strong><p lang={targetLang}>{proposal}</p>
        {item.accepted || item.origin === 'human' ? <p>{t('This segment already has a manual or accepted translation. Saving creates a separate draft.')}</p> : null}
        <div className="check-tools">
          {canSave && <Button busy={doing === 'saveSegmentCorrection'} disabled={locked}
            onClick={() => run('saveSegmentCorrection', { ...selection, text: proposal }, () => onSaved(order))}>
            {t('Save suggestion as draft')}
          </Button>}
          <Button variant="quiet" disabled={locked} onClick={() => setProposal('')}>{t('Discard suggestion')}</Button>
        </div>
      </div>}
      <ErrorBox message={error} />
    </div>
    {canInspect && item.page && <SourcePage key={place.page} document={document} max={pageCount} place={place}
      disabled={locked} onPage={setPage} reading={doing === 'inspectSourcePage'} reset={reset}
      read={region => run('inspectSourcePage', { ...document, page: place.page, region }, data => {
        setProposal(''); setReading(data.text)
      })} />}
  </div>
}

export function DocumentChecks({ revision, tasks, layout, layoutNotes, ...props }) {
  const { projectId, docId, targetLang } = props
  const { t, number, date } = useLocale()
  const [open, setOpen] = useState(false)
  const [category, setCategory] = useState('')
  const [pages, setPages] = useState([])
  const [selected, setSelected] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const cursor = pages.at(-1)
  const checks = useRemote(() => open ? post('checkDocument', { projectId, docId, targetLang, limit: 20,
    category: category || undefined, cursor }) : Promise.resolve(null), [open, projectId, docId, targetLang, revision, tasks, category, cursor, refresh])
  const report = open ? checks.value : null
  const items = report?.items ?? []
  const layoutItems = (layout?.warnings ?? []).map(note => {
    const match = /^([^:]+): ([0-9, –…()]+)$/.exec(note)
    if (!match || !layoutNotes.has(match[1])) return
    return { page: Number.parseInt(match[2], 10), label: t(layoutNotes.get(match[1])) + ' · ' + match[2] }
  }).filter(row => row?.page > 0)
  const change = (filter, position = []) => { setCategory(filter); setPages(position); setSelected(0) }
  const chosen = typeof selected === 'number' ? items[selected] ?? items[0] : selected
  const item = chosen ?? (report?.canInspect ? { page: 1 } : null)
  const describe = row => [row.page && t('Page {number}', { number: number(row.page) }),
    row.unitId && t('Segment {number}', { number: number(row.order + 1) }),
    ...row.codes.map(code => t(labels[code] ?? code))].filter(Boolean).join(' · ')
  return <div className="document-checks">
    <div className="check-tools check-summary">
      <Button variant="quiet" aria-expanded={open} onClick={() => setOpen(!open)}><span aria-hidden="true">{open ? '▾ ' : '▸ '}</span>{t('Translation checks')}
        {report && ' · ' + t(report.total === 1 ? '1 item to check' : '{count} items to check', { count: number(report.total) })}
      </Button>
      <span className="hint">{t('These checks are optional and do not add an export step.')}</span>
    </div>
    {open && <div className="check-panel">
      <div className="check-tools">
        <Select aria-label={t('Filter checks')} value={category} onChange={e => change(e.target.value)}>
          <option value="">{t('All findings')}</option>
          {Object.entries(report?.counts ?? {}).map(([code, total]) =>
            <option key={code} value={code}>{t(labels[code] ?? code)} ({number(total)})</option>)}
          <option value="segments">{t('All translatable segments')}</option>
        </Select>
        <Button variant="quiet" disabled={checks.loading} onClick={() => {
          change(''); setRefresh(n => n + 1)
        }}>{t('Refresh')}</Button>
        {checks.loading && <span role="status">{t('Checking…')}</span>}
        {pages.length > 0 && <Button variant="quiet" onClick={() => change(category, pages.slice(0, -1))}>{t('Previous results')}</Button>}
        {report?.nextCursor && <Button variant="quiet" onClick={() => change(category, [...pages, report.nextCursor])}>{t('Next results')}</Button>}
      </div>
      <ErrorBox message={checks.error} onRetry={() => { change(''); setRefresh(n => n + 1) }} />
      {report && !checks.error && <>
        {!!items.length && <div className="check-findings">
          {items.map((row, i) => <Button key={i} variant="quiet" aria-pressed={row === chosen} onClick={() => setSelected(i)}>
            {describe(row)}
          </Button>)}
        </div>}
        {!items.length && <p role="status">{t('No matching findings. Automatic checks can miss errors.')}</p>}
        {layoutItems.length > 0 && report.canInspect && <details className="check-layout">
          <summary>{t('Last exported PDF · {date}', { date: date(layout.createdAt) })}</summary>
          {layoutItems.map((row, i) => <Button variant="quiet" key={i} onClick={() => setSelected(row)}>{row.label}</Button>)}
        </details>}
        {item && <IssueDetail key={JSON.stringify([item.page, item.unitId, item.baseRevisionId, item.basisKey, item.label])}
          {...props} disabled={props.disabled || checks.loading} canInspect={report.canInspect} pageCount={report.pageCount} item={item}
          onSaved={order => { change(''); props.onSaved(order) }} />}
      </>}
    </div>}
  </div>
}
