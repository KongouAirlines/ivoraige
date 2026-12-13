import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useLocale } from './interface-locale.jsx'
import { api, query } from './client.mjs'
import { projectTaskPath } from './navigation.mjs'
import { Button, ErrorBox, Select, status } from './ui.jsx'
import { translationLanguages } from '../src/translation-languages.mjs'
import './project-batch-output.css'

const enc = encodeURIComponent
const modes = {
  source: 'Source content',
  'current-translation': 'Current translation',
  'accepted-translation': 'Accepted translation',
  'direct-translation': 'Direct result',
}

export function ProjectBatchOutput({ projectId, documents, tasks = [], canExport, supportsCurrent, onAdmitted }) {
  const { t, date, languageName } = useLocale()
  const [expanded, setExpanded] = useState(false)
  const [mode, setMode] = useState('source')
  const [language, setLanguage] = useState('')
  const [choices, setChoices] = useState(new Map())
  const [outcomes, setOutcomes] = useState([])
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const submitting = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const owned = documents.filter(doc => doc.projectId === projectId && doc.availableOutputs?.length)
  const direct = mode === 'direct-translation'
  const needsLanguage = mode === 'accepted-translation' || mode === 'current-translation'
  const { byId, directByDoc } = useMemo(() => {
    const byId = new Map()
    const directByDoc = new Map()
    if (expanded) for (const task of tasks) {
      byId.set(task.id, task)
      if (!task.docId || task.mode !== 'direct' || task.state !== 'succeeded' ||
          !task.targetLang || (task.projectId && task.projectId !== projectId)) continue
      if (!directByDoc.has(task.docId)) directByDoc.set(task.docId, [])
      directByDoc.get(task.docId).push(task)
    }
    return { byId, directByDoc }
  }, [expanded, projectId, tasks])
  const runs = docId => directByDoc.get(docId) ?? []
  const selected = owned.filter(doc => choices.has(doc.id))
  const locked = busy || outcomes.length > 0
  const ready = canExport && !locked && selected.length > 0 && (!needsLanguage || language) &&
    selected.every(doc => {
      const row = choices.get(doc.id)
      return doc.availableOutputs.includes(row.format) && (!direct || runs(doc.id).some(run => run.id === row.runId))
    })

  function change(docId, patch) {
    setChoices(previous => {
      const next = new Map(previous)
      if (patch === null) next.delete(docId)
      else next.set(docId, { ...next.get(docId), ...patch })
      return next
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (!ready || submitting.current) return
    submitting.current = true
    setBusy(true)
    const requested = selected.map(doc => ({
      doc, format: choices.get(doc.id).format,
      run: direct ? runs(doc.id).find(run => run.id === choices.get(doc.id).runId) : null,
    }))
    const next = []
    try {
      for (const { doc, format, run } of requested) {
        if (!active.current) return
        const documentPath = '/documents/' + enc(doc.id)
        let item
        try {
          // The direct renderer must support this exact frozen run. Verify before
          // admitting an export, rather than choosing another run or format.
          if (run) {
            const result = await api(documentPath + '/direct-translations/' + enc(run.id) + '/units' + query({ limit: 1 }))
            if (result.targetLang !== run.targetLang || !result.outputFormats?.includes(format))
              throw new Error(t('This format is not available for the selected direct result.'))
          }
          if (!active.current) return
          const { taskId, snapshotId } = await api(documentPath + '/export', { method: 'POST', body: {
            contentMode: mode,
            ...(run ? { translationTaskId: run.id, targetLang: run.targetLang } :
              needsLanguage ? { targetLang: language } : {}),
            outputs: [{ format }],
          } })
          if (!taskId || !snapshotId) throw new Error(t('The export could not be confirmed. Check project tasks.'))
          item = { id: doc.id, title: doc.title, taskId }
        } catch (error) {
          item = { id: doc.id, title: doc.title, error }
        }
        next.push(item)
        if (active.current) setOutcomes([...next])
      }
    } finally {
      if (active.current) {
        setBusy(false)
        onAdmitted?.()
      }
      submitting.current = false
    }
  }

  if (!canExport || !owned.length) return null
  return <details className="project-batch-output" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{t('Export multiple documents')}</summary>
    {expanded && <>
    <form onSubmit={submit} aria-label={t('Export multiple documents')}>
      <p className="hint">{t('Each document creates a separate frozen export task. No translation is requested.')}</p>
      <div className="row">
        <label>{t('Export content')}{' '}
          <Select disabled={locked} value={mode} onChange={event => setMode(event.target.value)}>
            {Object.entries(modes).filter(([value]) => value !== 'current-translation' || supportsCurrent)
              .map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </Select>
        </label>
        {needsLanguage && <label>{t('Target language')}{' '}
          <Select disabled={locked} value={language} required onChange={event => setLanguage(event.target.value)}>
            <option value="" disabled>{t('Choose target language')}</option>
            {[...translationLanguages, ['zh']].map(([code]) => <option key={code} value={code}>{languageName(code)}</option>)}
          </Select>
        </label>}
      </div>
      <ul className="project-batch-files">
        {owned.map(doc => {
          const row = choices.get(doc.id)
          const availableRuns = direct ? runs(doc.id) : []
          return <li key={doc.id}>
            <label><input data-ui="checkbox" type="checkbox" disabled={locked || direct && !row && !availableRuns.length}
              checked={Boolean(row)} onChange={event => change(doc.id, event.target.checked ?
                { format: doc.availableOutputs.includes('md') ? 'md' : doc.availableOutputs[0], runId: '' } : null)} />{' '}
              {doc.title}</label>
            {direct && !availableRuns.length && <span className="hint">{t('No completed direct translation for this document.')}</span>}
            {row && <label>{t('Export format')}{' '}
              <Select disabled={locked} value={row.format} onChange={event => change(doc.id, { format: event.target.value })}>
                {doc.availableOutputs.map(format => <option key={format} value={format}>{format.toUpperCase()}</option>)}
              </Select>
            </label>}
            {row && direct && availableRuns.length > 0 && <label>{t('Translation run')}{' '}
              <Select disabled={locked} value={row.runId} required onChange={event => change(doc.id, { runId: event.target.value })}>
                <option value="" disabled>{t('Choose a completed run')}</option>
                {availableRuns.map(run => <option key={run.id} value={run.id}>
                  {run.createdAt ? date(run.createdAt) : run.id} · {languageName(run.targetLang)}
                </option>)}
              </Select>
            </label>}
          </li>
        })}
      </ul>
      <div className="row">
        <Button type="submit" busy={busy} disabled={!ready}>{t('Export selected documents')}</Button>
        {outcomes.length > 0 && <Button type="button" variant="secondary" disabled={busy}
          onClick={() => { setChoices(new Map()); setOutcomes([]) }}>{t('Clear batch results')}</Button>}
      </div>
    </form>
    {outcomes.length > 0 && <ul className="project-batch-files">
      {outcomes.map(item => <li key={item.id}><strong>{item.title}</strong>{' '}
        {item.taskId ? <a data-ui="text-link" href={`#${projectTaskPath(projectId, item.taskId)}`}>
          {t('View task')} · {byId.has(item.taskId) ?
            status(byId.get(item.taskId).state) : t('Export submitted')}
        </a> : <><ErrorBox message={item.error} /><span className="hint">{t('Check project tasks before submitting this document again.')}</span></>}
      </li>)}
    </ul>}
    </>}
  </details>
}
