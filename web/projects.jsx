import { useLocale } from './interface-locale.jsx'
import { ProjectTermsPanel } from './project-terms.jsx'
import { ProjectBatchOutput } from './project-batch-output.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { api, allPages } from './client.mjs'
import { navigate, projectDocumentPath, projectPath, projectTaskPath } from './navigation.mjs'
import { Upload } from './document-upload.jsx'
import { Button, ErrorBox, Icon, useRemote } from './ui.jsx'
import { ProjectWorkflows } from './project-workflows.jsx'
import { workflowCopy } from './project-workflow-copy.mjs'
import { hasWorkflowOperation, projectWorkflowLocation, projectWorkflowPath } from './project-workflow-state.mjs'
import './projects.css'

export function Projects({ epoch, captureRouteVisit, startCreating = false }) {
  const { t, date: fmt } = useLocale()
  const [tick, setTick] = useState(0)
  const projects = useRemote(() => allPages('/projects'), [epoch, tick])
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const titleInput = useRef(null)
  useEffect(() => { if (startCreating) titleInput.current?.focus() }, [startCreating])
  async function create(event) {
    event.preventDefault()
    if (!title.trim() || submitting.current) return
    const isCurrent = captureRouteVisit()
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const { project } = await api('/projects', { method: 'POST', body: { title: title.trim() } })
      if (isCurrent()) navigate(projectPath(project.id))
    } catch (error) { setError(error) }
    finally { submitting.current = false; setBusy(false) }
  }
  return <main className="project-space projects-page" aria-label={t('Projects')}>
    <form className="project-create" data-tour-target="projects" aria-label={t('New project')} onSubmit={create}>
      <label htmlFor="project-title">{t('New project name')}</label>
      <div className="row"><input ref={titleInput} id="project-title" data-ui="input" value={title} maxLength={160}
        required onChange={event => setTitle(event.target.value)} disabled={busy} />
      <Button type="submit" busy={busy} disabled={!title.trim()}>{t('Create project')}</Button></div>
    </form>
    <ErrorBox message={error} />
    <section className="project-section" aria-labelledby="project-list-title">
      <h1 id="project-list-title" className="project-section-title">{t('Existing projects')}</h1>
      <ErrorBox message={projects.error} onRetry={() => setTick(value => value + 1)} />
      {!projects.value ? projects.loading && <p role="status">{t('Loading projects…')}</p> : projects.value.length ?
        <ul className="project-list">{[...projects.value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(project =>
          <li key={project.id}><a data-ui="document" href={`#${projectPath(project.id)}`}>
            <Icon name="book" /><strong>{project.title}</strong>
            <time dateTime={project.updatedAt}>{fmt(project.updatedAt)}</time><Icon name="next" />
          </a></li>)}</ul> : !projects.error && <p className="muted">{t('No projects yet.')}</p>}
    </section>
  </main>
}

function ProjectTask({ projectId, taskId, epoch, TaskCard, refresh, canUseTasks, historicalTask, onReturnToTasks }) {
  const { t } = useLocale()
  const heading = useRef(null)
  const data = useRemote(() => canUseTasks
    ? api(`/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`)
    : Promise.resolve(null),
    [projectId, taskId, epoch, canUseTasks])
  const task = canUseTasks ? data.value?.task : historicalTask
  useEffect(() => {
    if (window.location.hash === `#${projectTaskPath(projectId, taskId)}`) heading.current?.focus()
  }, [projectId, taskId])
  return <section className="task-detail" aria-label={t('Task details')}>
    <div className="project-task-head">
      <h3 ref={heading} tabIndex={-1}>{t('Task details')}</h3>
      <a data-ui="text-link" href={`#${projectPath(projectId)}`} onClick={onReturnToTasks}>{t('Back to task list')}</a>
    </div>
    <p className="task-reference">{t('Task ID')} <code>{taskId}</code></p>
    {canUseTasks && data.error ? <ErrorBox message={data.error} onRetry={refresh} /> : task ?
      <TaskCard task={task} projectId={projectId} refresh={refresh} readOnly={!canUseTasks} /> :
      canUseTasks ? <p role="status">{t('Loading tasks…')}</p> : <ErrorBox message={t('Task not found in this project.')} onRetry={refresh} />}
  </section>
}

export function ProjectDetail({ id, taskId, epoch, inputFormats, pdfStatus, mineruStatus,
  canImport, canUseTasks, TaskCard, DocumentCard, captureRouteVisit, capabilities, path, interactive = true,
  onWorkspaceDirtyChange }) {
  const locale = useLocale()
  const { t } = locale
  const tw = workflowCopy(locale)
  const projectOperation = id => capabilities?.operations?.some(operation => operation.id === id && operation.available)
  const showWorkflowView = hasWorkflowOperation(capabilities, 'list')
  const workflowSelection = showWorkflowView && !taskId ? projectWorkflowLocation(path) : null
  const [tick, setTick] = useState(0)
  const taskHeading = useRef(null)
  const base = `/projects/${encodeURIComponent(id)}`
  const data = useRemote(async () => {
    const [{ project }, tasks, documents] = await Promise.all([
      api(base), allPages(`${base}/tasks`), allPages(`${base}/documents`),
    ])
    return { project, tasks, documents }
  }, [id, epoch, tick])
  const refresh = () => setTick(value => value + 1)
  function returnToTasks(event) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    taskHeading.current?.focus()
  }
  const imported = (result, isCurrent) => {
    const target = result.taskId ? projectTaskPath(id, result.taskId)
      : result.document?.id ? projectDocumentPath(id, result.document.id) : null
    if (!target) throw new Error('The import returned no task ID. Refresh the project to see its history.')
    if (isCurrent()) navigate(target)
    refresh()
  }
  const unavailable = data.error ? <ErrorBox message={data.error} onRetry={refresh} />
    : !data.value ? <p role="status">{t('Loading projects…')}</p> : null
  if (unavailable) return <main className="project-space project-detail" aria-label={t('Project details')}>
    <a data-ui="text-link" className="project-back" href="#/projects"><Icon name="back" />{t('All projects')}</a>
    {unavailable}
  </main>

  const { project, tasks, documents } = data.value
  const otherTasks = taskId ? tasks.filter(task => task.id !== taskId) : tasks
  return <main className="project-space project-detail" aria-labelledby="project-detail-title">
    <header className="project-heading">
      <a data-ui="text-link" className="project-back" href="#/projects"><Icon name="back" />{t('All projects')}</a>
      <div className="project-name">
        <h1 id="project-detail-title">{project.title}</h1>
        <Button variant="quiet" onClick={refresh}>{t('Refresh')}</Button>
      </div>
    </header>
    {showWorkflowView && <nav className="project-view-nav" aria-label={tw('Project views')}>
      <a data-ui="text-link" href={`#${projectPath(id)}`} aria-current={!workflowSelection ? 'page' : undefined}>
        {tw('Project content')}
      </a>
      <a data-ui="text-link" href={`#${projectWorkflowPath(id)}`} aria-current={workflowSelection ? 'page' : undefined}>
        {tw('Workflows')}
      </a>
    </nav>}
    {workflowSelection ? <ProjectWorkflows projectId={id} selection={workflowSelection} capabilities={capabilities}
      documents={documents} epoch={`${epoch}:${tick}`} interactive={interactive} captureRouteVisit={captureRouteVisit}
      onWorkspaceDirtyChange={onWorkspaceDirtyChange} /> : <>
    <section className="project-section" aria-label={t('Project documents')}>
      <h2 className="project-section-title">{t('Documents')}</h2>
      {documents.length ? <div className="doc-grid">{documents.map(doc =>
        <DocumentCard key={doc.id} doc={doc} projectId={id} />)}</div> : <p className="muted">{t('No documents yet.')}</p>}
      {!taskId && <ProjectBatchOutput key={id} projectId={id} documents={documents} tasks={tasks}
        canExport={projectOperation('exportDocument')} supportsCurrent={capabilities?.features?.includes('current-translation')}
        onAdmitted={refresh} />}
      <div className="project-ingest">
        <section aria-label={t('Import document')}>
          <h3>{t('Import document')}</h3>
          {canImport ? <Upload compact projectId={id} capabilities={capabilities} inputFormats={inputFormats} pdfStatus={pdfStatus} mineruStatus={mineruStatus}
            captureRouteVisit={captureRouteVisit} onDone={imported} /> : <p className="muted">{t('Document import is unavailable in this configuration.')}</p>}
        </section>
      </div>
    </section>
    {!taskId && projectOperation('getProjectTerms') && <ProjectTermsPanel key={id} projectId={id}
      documents={documents} epoch={epoch} onDirtyChange={onWorkspaceDirtyChange} />}
    <section className="project-section" aria-label={t('Project tasks')}>
      <h2 ref={taskHeading} className="project-section-title" tabIndex={-1}>{t('Tasks and recovery')}</h2>
      {taskId && <ProjectTask key={taskId} projectId={id} taskId={taskId} epoch={`${epoch}:${tick}`}
        TaskCard={TaskCard} refresh={refresh} canUseTasks={canUseTasks}
        historicalTask={!canUseTasks ? tasks.find(task => task.id === taskId) : undefined}
        onReturnToTasks={returnToTasks} />}
      {taskId && otherTasks.length > 0 && <h3>{t('Other tasks')}</h3>}
      {otherTasks.length ? <div className="task-grid">{otherTasks.map(task =>
        <TaskCard key={task.id} task={task} projectId={id} refresh={refresh} readOnly={!canUseTasks} />)}</div>
        : !taskId && <p className="muted">{t('No tasks yet.')}</p>}
    </section>
    </>}
  </main>
}
