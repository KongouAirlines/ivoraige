// SPDX-License-Identifier: MIT
import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { projectPath, projectTaskPath } from './navigation.mjs'
import { Button, ErrorBox, Select, useRemote } from './ui.jsx'
import './project-pdf-tools.css'

// Physical page numbers are one based. Expand only bounded explicit ranges;
// nothing derives them automatically from printed page numbers.
export function parsePdfPages(value, limit = 5000, maxPage = 5000) {
  if (!value.trim()) return undefined
  const pages = new Set()
  for (const piece of value.split(/[,，]/)) {
    const match = piece.trim().match(/^([1-9]\d{0,3})(?:\s*[-–]\s*([1-9]\d{0,3}))?$/u)
    if (!match) return null
    const first = Number(match[1])
    const last = Number(match[2] ?? match[1])
    if (first > last || last > Math.min(maxPage, 5000) || last - first + 1 > limit) return null
    for (let page = first; page <= last; page++) {
      pages.add(page)
      if (pages.size > limit) return null
    }
  }
  return [...pages].sort((a, b) => a - b)
}

export function ProjectPdfTools({ projectId, docId, available, onSubmitted }) {
  if (!available || !projectId || !docId) return null
  return <PdfToolFields key={JSON.stringify([projectId, docId])} {...{ projectId, docId, onSubmitted }} />
}

function PdfToolFields({ projectId, docId, onSubmitted }) {
  const { t, lang, number } = useLocale()
  const label = (en, zh) => lang === 'zh-CN' ? zh : t(en)
  const [open, setOpen] = useState(false)
  const [tick, setTick] = useState(0)
  const [mode, setMode] = useState('')
  const [inputMode, setInputMode] = useState('text')
  const [tocText, setTocText] = useState('')
  const [tocPages, setTocPages] = useState('')
  const [pageOffset, setPageOffset] = useState('')
  const [ocrToc, setOcrToc] = useState(false)
  const [ocrPageText, setOcrPageText] = useState('')
  const [options, setOptions] = useState(null)
  const [rows, setRows] = useState([])
  const [replace, setReplace] = useState(false)
  const [source, setSource] = useState(null)
  const [pageBatch, setPageBatch] = useState(0)
  const [sourceDigest, setSourceDigest] = useState('')
  const [taskId, setTaskId] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const active = useRef(false)
  const nextRow = useRef(0)
  const openOnce = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const base = projectPath(projectId)
  const path = `${base}/documents/${encodeURIComponent(docId)}/pdf-tools`
  const capability = useRemote(() => open
    ? api(`${base}/pdf-tools`).then(value => value.tools)
    : Promise.resolve(null), [base, open, tick])
  const tools = capability.value
  const chosenMode = mode === 'searchable' && tools?.searchable ? mode
    : mode === 'bookmarks' && tools?.bookmarks ? mode
      : tools?.bookmarks ? 'bookmarks' : tools?.searchable ? 'searchable' : ''
  const installed = (tools?.languages ?? []).filter(name => typeof name === 'string')
  const selected = options !== null ? options.filter(name => installed.includes(name))
    : installed.includes('eng') ? ['eng'] : installed.length === 1 ? installed : []
  const requireSelection = tools?.searchable && !selected.length
  const upper = source?.pageCount ?? 5000
  const entries = rows.map(({ title, level, page }) => ({ title: title.trim(), level: Number(level), page: Number(page) }))
  const validEntries = entries.length > 0 && entries.every(({ title, level, page }, index) =>
    title && Number.isInteger(level) && level >= 1 && level <= 16 && level <= (entries[index - 1]?.level ?? 0) + 1
    && Number.isInteger(page) && page >= 1 && page <= upper)

  async function run(kind, fn) {
    if (active.current) return
    active.current = true
    setBusy(kind); setError(''); setResult('')
    try { await fn() }
    catch (failure) { if (mounted.current) setError(failure) }
    finally {
      active.current = false
      if (mounted.current) setBusy('')
    }
  }
  function inspect() {
    void run('inspect', async () => {
      const { inspection } = await api(path + '/inspect', { timeout: 90_000 })
      if (mounted.current) {
        setSource(inspection); setPageBatch(0)
        setSourceDigest(current => current || inspection.sourceDigest || '')
      }
    })
  }
  function suggest() {
    void run('suggest', async () => {
      const pages = parsePdfPages(tocPages, 40, upper)
      if (inputMode === 'pages' && !pages?.length)
        throw new Error(label('Choose up to 40 valid physical directory pages.', '请选择最多 40 个有效的目录所在实际页。'))
      if (inputMode === 'text' && !tocText.trim())
        throw new Error(label('Paste a table of contents first.', '请先粘贴目录。'))
      if (pageOffset !== '' && (!/^-?\d{1,4}$/.test(pageOffset.trim()) || Math.abs(Number(pageOffset)) > 5000))
        throw new Error(label('Use an integer page offset.', '页码偏移须为整数。'))
      if (inputMode === 'pages' && ocrToc && !selected.length)
        throw new Error(label('Choose an installed OCR language.', '请选择已安装的 OCR 语言。'))
      if (rows.length && !window.confirm(label('Replace the currently edited suggestions?', '替换当前正在编辑的书签建议？'))) return
      const body = {
        ...(inputMode === 'text' ? { tocText } : { tocPages: pages,
          ...(ocrToc && tools?.searchable ? { ocrToc: true, languages: selected } : {}) }),
        ...(pageOffset === '' ? {} : { pageOffset: Number(pageOffset) }),
      }
      const { suggestion } = await api(path + '/suggest-bookmarks', {
        method: 'POST', body, timeout: body.ocrToc ? 530_000 : 90_000,
      })
      if (!mounted.current) return
      setRows(suggestion.entries.map(row => ({ ...row, page: row.page ?? '', key: nextRow.current++ })))
      setSourceDigest(suggestion.sourceDigest ?? '')
      const failed = suggestion.failedOcrPages?.join(', ')
      setResult(failed
        ? label('OCR did not recognize every selected page: ', '下列目录页未识别：') + failed
        : suggestion.entries.length ? label('Check the physical destination of each bookmark before saving.', '保存前请核对每条书签的实际跳转页。')
          : label('No bookmark suggestions found. You can add one manually.', '未识别到书签建议，可以手动添加。'))
    })
  }
  function submit(event) {
    event.preventDefault()
    if (chosenMode === 'bookmarks' && !validEntries) return
    void run('submit', async () => {
      const pages = chosenMode === 'searchable' ? parsePdfPages(ocrPageText, 5000, upper) : undefined
      if (pages === null) throw new Error(label('Use valid physical pages and ranges, for example 2, 4–6.', '请输入有效的实际页和范围，例如 2, 4–6。'))
      if (chosenMode === 'searchable' && !selected.length)
        throw new Error(label('Choose an installed OCR language.', '请选择已安装的 OCR 语言。'))
      const body = {
        tool: chosenMode,
        ...(sourceDigest ? { sourceDigest } : {}),
        ...(chosenMode === 'bookmarks' ? { entries, replace } : { ...(pages ? { pages } : {}), languages: selected }),
      }
      const data = await api(path, { method: 'POST', body })
      if (mounted.current) { setTaskId(data.taskId); onSubmitted?.(data) }
    })
  }
  function update(key, value) { setRows(current => current.map(row => row.key === key ? { ...row, ...value } : row)) }
  function updateLanguage(event) {
    const next = [...event.target.selectedOptions].map(option => option.value)
    setOptions(next)
  }
  function question(labelText, children) { return <label className="project-pdf-field"><span>{labelText}</span>{children}</label> }
  const chooseLanguages = () => question(label('OCR languages', 'OCR 识别语言'), <Select multiple size={Math.min(4, Math.max(1, installed.length))}
    value={selected} onChange={updateLanguage} disabled={Boolean(busy)}>
    {installed.map(name => <option key={name} value={name}>{name}</option>)}
  </Select>)

  return <details className="project-pdf-tools" onToggle={event => {
    if (event.currentTarget.open && !openOnce.current) { openOnce.current = true; setOpen(true) }
  }}>
    <summary>{label('PDF tools', 'PDF 工具')}</summary>
    <div className="project-pdf-body">
      <p className="hint">{label('Creates a copy. The original stays unchanged. No translation or external service is used.', '只生成副本，不修改原件，不翻译，也不调用外部服务。')}</p>
      <ErrorBox message={capability.error} onRetry={() => setTick(n => n + 1)} />
      <ErrorBox message={error} />
      {open && capability.loading && !tools ? <p role="status">{label('Checking installed PDF tools…', '正在检查已安装的 PDF 工具…')}</p> : null}
      {tools && !chosenMode && <p role="status">{label('No local PDF tool is ready.', '没有可用的本地 PDF 工具。')}</p>}
      {tools?.missing?.length > 0 && <p className="hint">{label('Unavailable local dependencies: ', '缺少本地依赖：')}
        {tools.missing.join(', ')}</p>}
      {chosenMode && <form onSubmit={submit}>
        <div className="project-pdf-line">
          {question(label('Operation', '操作'), <Select value={chosenMode} disabled={Boolean(busy)} onChange={event => {
            setMode(event.target.value); setError(''); setResult('')
          }}>
            {tools.bookmarks && <option value="bookmarks">{label('Add or rebuild bookmarks', '添加或重建书签')}</option>}
            {tools.searchable && <option value="searchable">{label('Create searchable copy', '创建可搜索副本')}</option>}
          </Select>)}
          <Button type="button" variant="secondary" onClick={inspect} busy={busy === 'inspect'} disabled={Boolean(busy)}>
            {label('Inspect pages', '检查页面')}</Button>
        </div>
        {source && <details className="project-pdf-page-list">
          <summary>{label('Physical pages: ', '实际页数：')}{number(source.pageCount)}</summary>
          <ol start={pageBatch * 50 + 1}>
            {source.pages.slice(pageBatch * 50, pageBatch * 50 + 50).map(page => <li key={page.page}>
              {number(page.page)} · {page.label} · {page.textLayer === 'text' ? label('Text layer', '有文字层')
                : page.textLayer === 'no-text' ? label('No text layer detected', '未识别到文字层') : label('Unknown', '未能确定')}
            </li>)}
          </ol>
          {source.pages.length > 50 && <div className="project-pdf-line">
            <Button type="button" variant="quiet" disabled={pageBatch === 0} onClick={() => setPageBatch(value => value - 1)}>
              {label('Previous pages', '前一组页面')}</Button>
            <Button type="button" variant="quiet" disabled={(pageBatch + 1) * 50 >= source.pages.length}
              onClick={() => setPageBatch(value => value + 1)}>{label('Next pages', '后一组页面')}</Button>
          </div>}
        </details>}
        {chosenMode === 'bookmarks' ? <>
          {question(label('Directory source', '目录来源'), <Select value={inputMode} disabled={Boolean(busy)}
            onChange={event => setInputMode(event.target.value)}>
            <option value="text">{label('Paste table of contents', '粘贴目录')}</option>
            <option value="pages">{label('Extract from physical PDF pages', '从 PDF 实际页提取')}</option>
          </Select>)}
          {inputMode === 'text' ? question(label('Table of contents text', '目录文本'), <textarea data-ui="editor"
            value={tocText} maxLength={150000} disabled={Boolean(busy)} onChange={event => setTocText(event.target.value)} />)
            : <>
              {question(label('Physical directory pages, e.g. 2, 4–6', '目录所在实际页，如 2, 4–6'), <input data-ui="input"
                value={tocPages} maxLength={180} disabled={Boolean(busy)} onChange={event => setTocPages(event.target.value)} />)}
              {tools.searchable && <label className="project-pdf-check"><input type="checkbox" checked={ocrToc} disabled={Boolean(busy)}
                onChange={event => setOcrToc(event.target.checked)} /> {label('Use local OCR when a selected directory page has no text layer', '所选目录页无文字层时使用本地 OCR')}</label>}
              {ocrToc && tools.searchable && chooseLanguages()}
            </>}
          {question(label('Arabic printed-page offset (optional)', '阿拉伯印刷页码偏移（可选）'), <input data-ui="input" type="number"
            placeholder="0" value={pageOffset} min={-5000} max={5000} step={1}
            disabled={Boolean(busy)} onChange={event => setPageOffset(event.target.value)} />)}
          <div className="project-pdf-line">
            <Button type="button" variant="secondary" onClick={suggest} busy={busy === 'suggest'} disabled={Boolean(busy)}>
              {label('Suggest bookmarks', '生成书签建议')}</Button>
            <Button type="button" variant="quiet" disabled={Boolean(busy) || rows.length >= 1000} onClick={() => {
              const row = { key: nextRow.current++, title: '', page: '', level: 1 }
              setRows(current => [...current, row])
            }}>{label('Add bookmark', '添加书签')}</Button>
          </div>
          {rows.length > 0 && <ol className="project-pdf-bookmarks" aria-label={label('Editable bookmarks', '可编辑书签')}>
            {rows.map((row, i) => <li key={row.key}>
              {question(label('Title', '标题'), <input data-ui="input" value={row.title} maxLength={500} disabled={Boolean(busy)}
                onChange={event => update(row.key, { title: event.target.value })} />)}
              {question(label('Level', '层级'), <input data-ui="input" type="number" min={1} max={16} value={row.level} disabled={Boolean(busy)}
                onChange={event => update(row.key, { level: event.target.value })} />)}
              {question(label('Physical page', '实际页'), <input data-ui="input" type="number" min={1} max={upper} value={row.page}
                placeholder={row.printedLabel || undefined} disabled={Boolean(busy)} onChange={event => update(row.key, { page: event.target.value })} />)}
              <Button type="button" variant="quiet" aria-label={label('Remove bookmark ', '移除书签 ') + number(i + 1)}
                disabled={Boolean(busy)} onClick={() => setRows(current => current.filter(item => item.key !== row.key))}>
                {label('Remove', '移除')}</Button>
              {row.printedLabel && <small className="hint">{label('Printed page: ', '印刷页码：')}{row.printedLabel}</small>}
            </li>)}
          </ol>}
          {rows.length > 0 && !validEntries && <p className="hint" role="status">
            {label('Check titles, levels and physical pages. Do not skip levels.', '请核对标题、层级和实际页，层级不可跳级。')}</p>}
          <label className="project-pdf-check"><input type="checkbox" checked={replace} disabled={Boolean(busy)}
            onChange={event => setReplace(event.target.checked)} /> {label('Replace original bookmarks in the copy', '在副本中替换已有书签')}</label>
        </> : <>
          {question(label('Physical pages (empty: all)', '实际页（留空处理全部）'), <input data-ui="input" placeholder="2, 4–6" value={ocrPageText}
            maxLength={5000} disabled={Boolean(busy)} onChange={event => setOcrPageText(event.target.value)} />)}
          {chooseLanguages()}
          <p className="hint">{label('Pages with existing searchable text are kept as they are.', '已含可搜索文字的页面保持不变。')}</p>
        </>}
        {result && <p role="status">{result}</p>}
        <Button type="submit" busy={busy === 'submit'}
          disabled={Boolean(busy) || (chosenMode === 'bookmarks' ? !validEntries : requireSelection)}>
          {chosenMode === 'bookmarks' ? label('Save bookmark copy', '保存书签副本') : label('Create searchable copy', '创建可搜索副本')}</Button>
      </form>}
      {taskId && <p role="status">{label('PDF task queued. ', '已提交 PDF 任务。')}
        <a data-ui="text-link" href={`#${projectTaskPath(projectId, taskId)}`}>{label('View task and output', '查看任务和产物')}</a></p>}
    </div>
  </details>
}
