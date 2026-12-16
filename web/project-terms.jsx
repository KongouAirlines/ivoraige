import React, { useEffect, useRef, useState } from 'react'
import { api } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { Button, ErrorBox, Select, useRemote, useSavingGuard } from './ui.jsx'
import './project-terms.css'

const libraryPath = '/term-libraries'
const sourceLimit = 1_000_000
const entriesPerPage = 12
const maxEntries = 4000
const languageTag = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/
const sameOrder = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])
const emptyLibrary = () => ({ name: '', entries: [] })
const lines = value => [...new Set(value.split(',').map(item => item.trim()).filter(Boolean))]

const strings = {
  Terms: '术语',
  'No term libraries yet.': '还没有术语库。',
  'Selected libraries': '所用术语库',
  'Only confirmed terms with a matching scope are used.': '只使用范围匹配的已确认词条。',
  'Save selected libraries': '保存选择',
  'Reload selected libraries': '重新载入选择',
  'Library selection saved.': '术语库选择已保存。',
  'Discard unsaved library selection?': '放弃尚未保存的术语库选择？',
  'Move up': '上移',
  'Move down': '下移',
  'Manage term libraries': '管理术语库',
  'Term library': '术语库',
  'New library': '新建术语库',
  'Library name': '术语库名称',
  'Save library': '保存词库',
  'Reload library': '重新载入词库',
  'Library saved. Attach it separately if needed.': '词库已保存。需要使用时请另行选择。',
  'Discard unsaved library edits?': '放弃尚未保存的词库修改？',
  'Collect from a bilingual glossary': '从双语词表提取候选',
  'Project source': '项目来源文档',
  'Select a source': '选择来源文档',
  'Add a document before collecting source-scoped candidates.': '先添加项目文档，才能提取限定于该文档的候选。',
  'Use tab-separated source and target terms; an optional third column is the definition.': '每行用制表符分隔原词与译名，可加第三列定义。',
  'Bilingual glossary rows': '双语词表',
  'Source language tag': '原文语言代码',
  'Target language tag': '目标语言代码',
  'Collect candidates': '提取候选',
  'No explicit bilingual pairs were found.': '没有找到明确的双语词对。',
  'Review candidates before confirming. Nothing is used until the library is saved and attached.': '核对后再逐条确认；词库保存并选用前不会生效。',
  'Add term': '添加词条',
  'Source term': '原词',
  'Target term': '译名',
  'Confirmed': '已确认',
  'Remove term': '删除词条',
  'Scope and evidence': '范围与依据',
  'Term category': '词条类别',
  General: '通用',
  Specialized: '专用',
  'This project only': '仅限本项目',
  'Applicable source ID': '适用的来源 ID',
  'Applicable section ID': '适用的章节 ID',
  'Applicable domains (comma separated)': '适用领域（逗号分隔）',
  'Aliases (comma separated)': '别名（逗号分隔）',
  'Context keywords (comma separated)': '语境关键词（逗号分隔）',
  'Case-sensitive': '区分大小写',
  Definition: '定义',
  'Evidence excerpt': '来源摘录',
  'Evidence line': '来源行',
  'Previous entries': '上一页词条',
  'Next entries': '下一页词条',
  'Reload before saving: this library changed in another window.': '词库已在其他窗口修改，保存前请重新载入。',
  'Reload before saving: the project selection changed in another window.': '其他窗口已修改项目选择，保存前请重新载入。',
  'A specialized term requires project, source, or domain scope.': '专用词条需要项目、来源或领域范围。',
  'A section requires a source ID.': '设置章节时也要指定来源 ID。',
  'Enter distinct source and target language tags.': '请填写不同的原文和目标语言代码。',
  'Supply the source and target for each term.': '请填写每条的原词和译名。',
  'A term library can contain at most 4,000 entries.': '一个术语库最多包含 4000 条词条。',
}
const useCopy = () => {
  const { lang, t } = useLocale()
  return key => lang.startsWith('zh') ? strings[key] ?? t(key) : t(key)
}

function preparedEntries(entries) {
  return entries.map(entry => {
    if (!entry.source.trim() || !entry.target.trim()) return null
    const scope = Object.fromEntries(Object.entries(entry.scope ?? {}).filter(([, value]) =>
      Array.isArray(value) ? value.length : Boolean(value?.trim())))
    if (scope.sectionId && !scope.sourceId) return null
    if (entry.category === 'specialized' && !scope.sourceId && !scope.projectId && !scope.domains?.length) return null
    return Object.fromEntries(Object.entries({ ...entry,
      scope: Object.keys(scope).length ? scope : undefined,
      contextKeywords: entry.contextKeywords?.length ? entry.contextKeywords : undefined,
      aliases: entry.aliases?.length ? entry.aliases : undefined,
      definition: entry.definition?.trim() || undefined,
    }).filter(([, value]) => value !== undefined))
  })
}

function checkPair(source, target) {
  return languageTag.test(source) && languageTag.test(target) &&
    source.toLowerCase() !== 'auto' && target.toLowerCase() !== 'auto' && source.toLowerCase() !== target.toLowerCase()
}

function TermsWorkspace({ projectId, documents, epoch, onDirtyChange }) {
  const copy = useCopy()
  const projectTermsPath = `/projects/${encodeURIComponent(projectId)}/terms`
  const [tick, setTick] = useState(0)
  const data = useRemote(async () => {
    const [{ libraries }, { terms }] = await Promise.all([api(libraryPath), api(projectTermsPath)])
    return { libraries, terms }
  }, [projectId, epoch, tick])
  const [selection, setSelection] = useState(null)
  const selected = selection?.libraryIds ?? data.value?.terms.libraryIds ?? []
  const selectionDirty = selection && !sameOrder(selection.original, selected)
  const [selectionError, setSelectionError] = useState(null)
  const [selectionSaved, setSelectionSaved] = useState(false)
  const [busy, setBusy] = useState('')
  useSavingGuard(busy === 'library' || busy === 'selection')
  const pending = useRef(false)
  const [libraryId, setLibraryId] = useState('')
  const [library, setLibrary] = useState(emptyLibrary)
  const [libraryDirty, setLibraryDirty] = useState(false)
  const [libraryError, setLibraryError] = useState(null)
  const [librarySaved, setLibrarySaved] = useState(false)
  const [page, setPage] = useState(0)
  const [candidateError, setCandidateError] = useState(null)
  const [candidateText, setCandidateText] = useState('')
  const [candidateSource, setCandidateSource] = useState('')
  const [sourceLanguage, setSourceLanguage] = useState('en')
  const [targetLanguage, setTargetLanguage] = useState('zh-CN')
  const currentSource = documents.find(item => item.id === candidateSource && item.sourceId)

  useEffect(() => {
    onDirtyChange?.(Boolean(selectionDirty || libraryDirty || candidateText.trim()))
    return () => onDirtyChange?.(false)
  }, [onDirtyChange, selectionDirty, libraryDirty, candidateText])

  async function action(label, fn, onError) {
    if (pending.current) return
    pending.current = true
    setBusy(label)
    onError(null)
    try { await fn() }
    catch (error) { onError(error) }
    finally { pending.current = false; setBusy('') }
  }

  function updateSelection(libraryIds) {
    const initial = data.value.terms
    setSelection({ original: selection?.original ?? initial.libraryIds,
      expectedSelectionId: selection ? selection.expectedSelectionId : initial.selectionId, libraryIds })
    setSelectionSaved(false)
  }
  function moveLibrary(index, amount) {
    const next = [...selected]
    ;[next[index], next[index + amount]] = [next[index + amount], next[index]]
    updateSelection(next)
  }
  function saveSelection() {
    if (!selectionDirty) return
    return action('selection', async () => {
      const { terms } = await api(projectTermsPath, { method: 'PATCH',
        body: { expectedSelectionId: selection.expectedSelectionId, libraryIds: selected } })
      data.setValue(current => ({ ...current, terms }))
      setSelection(null)
      setSelectionSaved(true)
      setTick(value => value + 1)
    }, setSelectionError)
  }
  function reloadSelection() {
    if (selectionDirty && !window.confirm(copy('Discard unsaved library selection?'))) return
    setSelection(null)
    setSelectionError(null)
    setSelectionSaved(false)
    setTick(value => value + 1)
  }
  function findLibrary(nextId, reload = false) {
    if ((!reload && libraryId === nextId) || (libraryDirty && !window.confirm(copy('Discard unsaved library edits?')))) return
    return action('open', async () => {
      const next = nextId ? (await api(`${libraryPath}/${encodeURIComponent(nextId)}`)).library : emptyLibrary()
      setLibraryId(nextId)
      setLibrary(next)
      setLibraryDirty(false)
      setLibrarySaved(false)
      setPage(0)
    }, setLibraryError)
  }
  function editLibrary(changes) {
    setLibrary(current => ({ ...current, ...changes }))
    setLibraryDirty(true)
    setLibrarySaved(false)
  }
  function changeEntry(index, changes) {
    editLibrary({ entries: library.entries.map((entry, i) => i === index ? { ...entry, ...changes } : entry) })
  }
  const totalPages = Math.max(1, Math.ceil(library.entries.length / entriesPerPage))
  const currentPage = Math.min(totalPages - 1, page)
  function appendEntries(entries) {
    editLibrary({ entries: [...library.entries, ...entries] })
    setPage(Math.floor(library.entries.length / entriesPerPage))
  }
  function collectCandidates(event) {
    event.preventDefault()
    if (!currentSource || !candidateText.trim()) return
    if (!checkPair(sourceLanguage, targetLanguage)) return setCandidateError(copy('Enter distinct source and target language tags.'))
    return action('candidates', async () => {
      const { entries } = await api(`/projects/${encodeURIComponent(projectId)}/term-candidates`, {
        method: 'POST', body: { sourceId: currentSource.sourceId, sourceLanguage, targetLanguage, text: candidateText },
      })
      if (!entries.length) return setCandidateError(copy('No explicit bilingual pairs were found.'))
      if (library.entries.length + entries.length > maxEntries)
        return setCandidateError(copy('A term library can contain at most 4,000 entries.'))
      appendEntries(entries.map(entry => ({ ...entry, status: 'candidate' })))
      setCandidateText('')
    }, setCandidateError)
  }
  function saveLibrary(event) {
    event.preventDefault()
    if (!libraryDirty || !library.name.trim()) return
    if (library.entries.some(entry => !checkPair(entry.sourceLanguage, entry.targetLanguage)))
      return setLibraryError(copy('Enter distinct source and target language tags.'))
    if (library.entries.some(entry => entry.scope?.sectionId && !entry.scope?.sourceId))
      return setLibraryError(copy('A section requires a source ID.'))
    if (library.entries.some(entry => entry.category === 'specialized' && !entry.scope?.projectId && !entry.scope?.sourceId && !entry.scope?.domains?.length))
      return setLibraryError(copy('A specialized term requires project, source, or domain scope.'))
    const entries = preparedEntries(library.entries)
    if (entries.some(entry => !entry)) return setLibraryError(copy('Supply the source and target for each term.'))
    return action('library', async () => {
      const path = libraryId ? `${libraryPath}/${encodeURIComponent(libraryId)}` : libraryPath
      const { library: next } = await api(path, { method: libraryId ? 'PATCH' : 'POST',
        body: { name: library.name, entries, ...(libraryId ? { expectedRevisionId: library.revisionId } : {}) } })
      setLibraryId(next.libraryId)
      setLibrary(next)
      setLibraryDirty(false)
      setLibrarySaved(true)
      setTick(value => value + 1)
    }, setLibraryError)
  }
  const available = data.value?.libraries ?? []
  const byId = new Map(available.map(entry => [entry.libraryId, entry]))
  const selectionMessage = selectionError?.code === 'CONFLICT'
    ? copy('Reload before saving: the project selection changed in another window.') : selectionError
  const libraryMessage = libraryError?.code === 'CONFLICT'
    ? copy('Reload before saving: this library changed in another window.') : libraryError
  const disabled = Boolean(busy)
  return <section className="project-terms" aria-label={copy('Terms')}>
    <div className="project-terms-head">
      <h2>{copy('Terms')}</h2>
      <p className="muted">{copy('Only confirmed terms with a matching scope are used.')}</p>
    </div>
    <ErrorBox message={data.error} onRetry={reloadSelection} />
    {data.value && <>
      <fieldset disabled={disabled || data.loading}>
        <legend>{copy('Selected libraries')}</legend>
        {!available.length ? <p className="muted">{copy('No term libraries yet.')}</p> : <ul className="project-terms-library-order">
          {[...selected, ...available.filter(entry => !selected.includes(entry.libraryId)).map(entry => entry.libraryId)].map(lid => {
            const index = selected.indexOf(lid)
            const title = byId.get(lid)?.name ?? lid
            return <li key={lid}>
              <label><input type="checkbox" checked={index >= 0} onChange={() =>
                updateSelection(index >= 0 ? selected.filter(item => item !== lid) : [...selected, lid])} /> {title}</label>
              {index >= 0 && <div className="project-terms-actions">
                <Button type="button" variant="secondary" disabled={index === 0} aria-label={`${copy('Move up')}: ${title}`}
                  onClick={() => moveLibrary(index, -1)}>{copy('Move up')}</Button>
                <Button type="button" variant="secondary" disabled={index === selected.length - 1} aria-label={`${copy('Move down')}: ${title}`}
                  onClick={() => moveLibrary(index, 1)}>{copy('Move down')}</Button>
              </div>}
            </li>
          })}
        </ul>}
        <div className="project-terms-actions">
          <Button type="button" busy={busy === 'selection'} disabled={!selectionDirty || selectionError?.code === 'CONFLICT'}
            onClick={saveSelection}>{copy('Save selected libraries')}</Button>
          {selectionError?.code === 'CONFLICT' && <Button type="button" variant="secondary" onClick={reloadSelection}>
            {copy('Reload selected libraries')}</Button>}
        </div>
      </fieldset>
      <ErrorBox message={selectionMessage} />
      {selectionSaved && <p role="status">{copy('Library selection saved.')}</p>}
      <details className="project-terms-manager">
        <summary>{copy('Manage term libraries')}</summary>
        <label className="project-terms-field"><span>{copy('Term library')}</span>
          <Select disabled={disabled} value={libraryId} onChange={event => findLibrary(event.target.value)}>
            <option value="">{copy('New library')}</option>
            {available.map(entry => <option key={entry.libraryId} value={entry.libraryId}>{entry.name}</option>)}
          </Select>
        </label>
        <details className="project-terms-builder">
          <summary>{copy('Collect from a bilingual glossary')}</summary>
          {!documents.some(item => item.sourceId) ? <p className="muted">{copy('Add a document before collecting source-scoped candidates.')}</p> :
            <form onSubmit={collectCandidates}>
              <fieldset disabled={disabled}>
                <label className="project-terms-field"><span>{copy('Project source')}</span>
                  <Select value={candidateSource} onChange={event => {
                    const id = event.target.value
                    setCandidateSource(id)
                    const language = documents.find(item => item.id === id)?.language
                    if (language && languageTag.test(language) && language !== 'auto') setSourceLanguage(language)
                  }}>
                    <option value="">{copy('Select a source')}</option>
                    {documents.filter(item => item.sourceId).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                  </Select>
                </label>
                <div className="project-terms-pair">
                  <label>{copy('Source language tag')}<input data-ui="input" maxLength={40} value={sourceLanguage}
                    onChange={event => setSourceLanguage(event.target.value.trim())} /></label>
                  <label>{copy('Target language tag')}<input data-ui="input" maxLength={40} value={targetLanguage}
                    onChange={event => setTargetLanguage(event.target.value.trim())} /></label>
                </div>
                <label className="project-terms-field multiline"><span>{copy('Bilingual glossary rows')}</span>
                  <textarea data-ui="editor" maxLength={sourceLimit} rows={4} value={candidateText}
                    onChange={event => setCandidateText(event.target.value)} />
                </label>
                <p className="muted">{copy('Use tab-separated source and target terms; an optional third column is the definition.')}</p>
                <Button type="submit" busy={busy === 'candidates'} disabled={!currentSource || !candidateText.trim()}>
                  {copy('Collect candidates')}</Button>
              </fieldset>
            </form>}
          <ErrorBox message={candidateError} />
        </details>
        <form onSubmit={saveLibrary}>
          <fieldset disabled={disabled}>
            <label className="project-terms-field"><span>{copy('Library name')}</span>
              <input data-ui="input" value={library.name} maxLength={160} onChange={event => editLibrary({ name: event.target.value })} />
            </label>
            {library.entries.some(entry => entry.status === 'candidate') &&
              <p className="muted">{copy('Review candidates before confirming. Nothing is used until the library is saved and attached.')}</p>}
            {library.entries.slice(currentPage * entriesPerPage, (currentPage + 1) * entriesPerPage).map((entry, i) => {
              const index = currentPage * entriesPerPage + i
              return <TermEntry key={entry.id ?? index} entry={entry} index={index}
                projectId={projectId} update={changes => changeEntry(index, changes)}
                remove={() => editLibrary({ entries: library.entries.filter((_, n) => n !== index) })} />
            })}
            <div className="project-terms-actions">
              {totalPages > 1 && <>
                <Button type="button" variant="secondary" disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}>{copy('Previous entries')}</Button>
                <span>{currentPage + 1} / {totalPages}</span>
                <Button type="button" variant="secondary" disabled={currentPage === totalPages - 1}
                  onClick={() => setPage(currentPage + 1)}>{copy('Next entries')}</Button>
              </>}
              <Button type="button" variant="secondary" disabled={library.entries.length >= maxEntries} onClick={() => appendEntries([{
                source: '', target: '', sourceLanguage, targetLanguage, category: 'specialized', status: 'candidate',
                scope: { projectId },
              }])}>{copy('Add term')}</Button>
              <Button type="submit" busy={busy === 'library'} disabled={!libraryDirty || !library.name.trim() || libraryError?.code === 'CONFLICT'}>
                {copy('Save library')}</Button>
              {libraryError?.code === 'CONFLICT' && libraryId && <Button type="button" variant="secondary"
                onClick={() => findLibrary(libraryId, true)}>{copy('Reload library')}</Button>}
            </div>
          </fieldset>
        </form>
        <ErrorBox message={libraryMessage} />
        {librarySaved && <p role="status">{copy('Library saved. Attach it separately if needed.')}</p>}
      </details>
    </>}
  </section>
}

function TermEntry({ entry, index, projectId, update, remove }) {
  const copy = useCopy()
  const scope = entry.scope ?? {}
  const setScope = changes => update({ scope: { ...scope, ...changes } })
  const scopeInput = (key, label) => <label className="project-terms-field"><span>{copy(label)}</span>
    <input data-ui="input" maxLength={key === 'sourceId' ? 32768 : 240} value={scope[key] ?? ''}
      onChange={event => setScope({ [key]: event.target.value })} /></label>
  return <article className="project-terms-entry" aria-label={`#${index + 1}`}>
    <div className="project-terms-pair">
      <label>{copy('Source term')}<input data-ui="input" maxLength={240} value={entry.source}
        onChange={event => update({ source: event.target.value })} /></label>
      <label>{copy('Target term')}<input data-ui="input" maxLength={240} value={entry.target}
        onChange={event => update({ target: event.target.value })} /></label>
    </div>
    <div className="project-terms-actions">
      <label><input type="checkbox" checked={entry.status === 'confirmed'}
        onChange={event => update({ status: event.target.checked ? 'confirmed' : 'candidate' })} /> {copy('Confirmed')}</label>
      <Button type="button" variant="secondary" onClick={remove}>{copy('Remove term')}</Button>
    </div>
    <details>
      <summary>{copy('Scope and evidence')}</summary>
      <label className="project-terms-field"><span>{copy('Term category')}</span>
        <Select value={entry.category} onChange={event => update({ category: event.target.value })}>
          <option value="specialized">{copy('Specialized')}</option><option value="general">{copy('General')}</option>
        </Select>
      </label>
      <div className="project-terms-pair">
        <label>{copy('Source language tag')}<input data-ui="input" maxLength={40} value={entry.sourceLanguage}
          onChange={event => update({ sourceLanguage: event.target.value.trim() })} /></label>
        <label>{copy('Target language tag')}<input data-ui="input" maxLength={40} value={entry.targetLanguage}
          onChange={event => update({ targetLanguage: event.target.value.trim() })} /></label>
      </div>
      <p><label><input type="checkbox" checked={Boolean(scope.projectId)} disabled={Boolean(scope.projectId && scope.projectId !== projectId)}
        onChange={event => setScope({ projectId: event.target.checked ? projectId : undefined })} />
        {' '}{copy('This project only')}{scope.projectId && scope.projectId !== projectId ? ` (${scope.projectId})` : ''}</label></p>
      {scopeInput('sourceId', 'Applicable source ID')}
      {scopeInput('sectionId', 'Applicable section ID')}
      <CommaInput value={scope.domains} label={copy('Applicable domains (comma separated)')} onCommit={domains => setScope({ domains })} />
      <CommaInput value={entry.aliases} label={copy('Aliases (comma separated)')} onCommit={aliases => update({ aliases })} />
      <CommaInput value={entry.contextKeywords} label={copy('Context keywords (comma separated)')} onCommit={contextKeywords => update({ contextKeywords })} />
      <p><label><input type="checkbox" checked={Boolean(entry.caseSensitive)} onChange={event => update({ caseSensitive: event.target.checked })} />
        {' '}{copy('Case-sensitive')}</label></p>
      <label className="project-terms-field multiline"><span>{copy('Definition')}</span>
        <textarea data-ui="editor" maxLength={4000} rows={2} value={entry.definition ?? ''}
          onChange={event => update({ definition: event.target.value })} /></label>
      {entry.evidence && <dl className="project-terms-evidence">
        <dt>{copy('Evidence excerpt')}</dt><dd><q>{entry.evidence.excerpt}</q></dd>
        {entry.evidence.line && <><dt>{copy('Evidence line')}</dt><dd>{entry.evidence.line}</dd></>}
      </dl>}
    </details>
  </article>
}

function CommaInput({ value, label, onCommit }) {
  const joined = value?.join(', ') ?? ''
  const [edit, setEdit] = useState(null)
  return <label className="project-terms-field"><span>{label}</span><input data-ui="input" value={edit ?? joined} maxLength={6025}
    onChange={event => { setEdit(event.target.value); onCommit(lines(event.target.value)) }}
    onBlur={() => setEdit(null)} /></label>
}

export function ProjectTermsPanel({ projectId, documents = [], epoch = 0, onDirtyChange }) {
  if (!projectId) return null
  return <TermsWorkspace key={projectId} {...{ projectId, documents, epoch, onDirtyChange }} />
}
