import { useLocale } from './interface-locale.jsx'
import React, { useId, useRef, useState } from 'react'
import { api, allPages } from './client.mjs'
import { projectPath } from './navigation.mjs'
import { Button, ErrorBox, Select, useRemote } from './ui.jsx'

// Both entry points use the same explicit membership operation. No import or translation.
export function ProjectDocumentJoin({ projectId, sourceDocument, candidateVersion, disabled, onJoined, onRefresh, onOpenProject }) {
  const { t } = useLocale()
  const inputId = useId()
  const submitting = useRef(false)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [joinedId, setJoinedId] = useState('')
  const [tick, setTick] = useState(0)
  const candidates = useRemote(() => sourceDocument?.projectId ? Promise.resolve([]) :
    allPages(projectId ? '/documents' : '/projects'),
  [projectId, sourceDocument?.id, sourceDocument?.projectId, candidateVersion, tick])
  const options = (candidates.value ?? []).filter(item => !projectId || (!item.projectId && item.id !== joinedId))
  const available = options.some(item => item.id === selected)

  async function join(event) {
    event.preventDefault()
    if (submitting.current || disabled || candidates.loading || !available) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const target = projectId || selected
      const docId = sourceDocument?.id || selected
      const { document } = await api(`/projects/${encodeURIComponent(target)}/documents`, {
        method: 'POST', body: { docId },
      })
      setJoinedId(docId)
      setSelected('')
      onJoined?.(document)
    } catch (error) {
      setError(error.message)
      if (error.code === 'CONFLICT') onRefresh?.()
    } finally {
      submitting.current = false
      setBusy(false)
      setTick(value => value + 1)
    }
  }

  if (sourceDocument?.projectId) return <div className="document-project">
    <a data-ui="text-link" href={`#${projectPath(sourceDocument.projectId)}`} onClick={onOpenProject}>{t('Parent project →')}</a>
  </div>

  return <form className="project-document-join" onSubmit={join} aria-label={t('Add to project')}>
    <label htmlFor={inputId}>{projectId ? t('Unassigned document') : t('Add to project')}</label>
    <div className="row">
      <Select id={inputId} value={available ? selected : ''} disabled={disabled || busy || candidates.loading}
        onChange={event => setSelected(event.target.value)}>
        <option value="">{candidates.loading ? t('Loading…') : projectId ? t('Choose an existing document') : t('Choose project')}</option>
        {options.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </Select>
      <Button type="submit" variant="secondary" busy={busy}
        disabled={disabled || candidates.loading || !available || Boolean(candidates.error)}>
        {projectId ? t('Add document') : t('Add to project')}
      </Button>
    </div>
    {!candidates.loading && !candidates.error && !options.length && <p className="hint">
      {projectId ? t('No unassigned documents.') : <>{t('No projects yet.')} <a data-ui="text-link" href="#/projects" onClick={onOpenProject}>{t('Create project')}</a></>}
    </p>}
    {joinedId && !error && <p role="status">{t('Added to project.')}</p>}
    <ErrorBox message={error || candidates.error} onRetry={() => setTick(value => value + 1)} />
  </form>
}
