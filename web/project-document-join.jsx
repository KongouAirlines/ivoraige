import React, { useId, useRef, useState } from 'react'
import { api, allPages } from './client.mjs'
import { projectPath } from './navigation.mjs'
import { Button, ErrorBox, Select, useRemote } from './ui.jsx'

// Both entry points use the same explicit membership operation. No import or translation.
export function ProjectDocumentJoin({ projectId, sourceDocument, candidateVersion, disabled, onJoined, onRefresh, onOpenProject }) {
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
    <a data-ui="text-link" href={`#${projectPath(sourceDocument.projectId)}`} onClick={onOpenProject}>所属项目 →</a>
  </div>

  return <form className="project-document-join" onSubmit={join} aria-label="加入项目">
    <label htmlFor={inputId}>{projectId ? '未归属文档' : '加入项目'}</label>
    <div className="row">
      <Select id={inputId} value={available ? selected : ''} disabled={disabled || busy || candidates.loading}
        onChange={event => setSelected(event.target.value)}>
        <option value="">{candidates.loading ? '正在读取…' : projectId ? '选择已有文档' : '选择项目'}</option>
        {options.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </Select>
      <Button type="submit" variant="secondary" busy={busy}
        disabled={disabled || candidates.loading || !available || Boolean(candidates.error)}>
        {projectId ? '加入文档' : '加入项目'}
      </Button>
    </div>
    {!candidates.loading && !candidates.error && !options.length && <p className="hint">
      {projectId ? '没有未归属的文档。' : <>还没有项目。<a data-ui="text-link" href="#/projects" onClick={onOpenProject}>创建项目</a></>}
    </p>}
    {joinedId && !error && <p role="status">已加入项目。</p>}
    <ErrorBox message={error || candidates.error} onRetry={() => setTick(value => value + 1)} />
  </form>
}
