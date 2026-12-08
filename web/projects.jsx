import React, { useEffect, useRef, useState } from 'react'
import { api, allPages } from './client.mjs'
import { documentPath, navigate, projectPath, projectTaskPath } from './navigation.mjs'
import { Upload } from './document-upload.jsx'
import { ProjectDocumentJoin } from './project-document-join.jsx'
import { Button, ErrorBox, fmt, Icon, useRemote } from './ui.jsx'
import './projects.css'

export function Projects({ epoch, captureRouteVisit, startCreating = false }) {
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
    } catch (error) { setError(error.message) }
    finally { submitting.current = false; setBusy(false) }
  }
  return <main className="project-space projects-page" aria-label="项目">
    <form className="project-create" aria-label="新建项目" onSubmit={create}>
      <label htmlFor="project-title">新项目名称</label>
      <div className="row"><input ref={titleInput} id="project-title" data-ui="input" value={title} maxLength={160}
        required onChange={event => setTitle(event.target.value)} disabled={busy} />
      <Button type="submit" busy={busy} disabled={!title.trim()}>创建项目</Button></div>
    </form>
    <ErrorBox message={error} />
    <section className="project-section" aria-labelledby="project-list-title">
      <h1 id="project-list-title" className="project-section-title">已有项目</h1>
      <ErrorBox message={projects.error} onRetry={() => setTick(value => value + 1)} />
      {!projects.value ? projects.loading && <p role="status">正在读取项目…</p> : projects.value.length ?
        <ul className="project-list">{[...projects.value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(project =>
          <li key={project.id}><a data-ui="document" href={`#${projectPath(project.id)}`}>
            <Icon name="book" /><strong>{project.title}</strong>
            <time dateTime={project.updatedAt}>{fmt(project.updatedAt)}</time><Icon name="next" />
          </a></li>)}</ul> : !projects.error && <p className="muted">暂无项目。</p>}
    </section>
  </main>
}

function ProjectTask({ projectId, taskId, epoch, TaskCard, refresh, canUseTasks, historicalTask, onReturnToTasks }) {
  const heading = useRef(null)
  const data = useRemote(() => canUseTasks
    ? api(`/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`)
    : Promise.resolve(null),
    [projectId, taskId, epoch, canUseTasks])
  const task = canUseTasks ? data.value?.task : historicalTask
  useEffect(() => {
    if (window.location.hash === `#${projectTaskPath(projectId, taskId)}`) heading.current?.focus()
  }, [projectId, taskId])
  return <section className="task-detail" aria-label="任务详情">
    <div className="project-task-head">
      <h3 ref={heading} tabIndex={-1}>任务详情</h3>
      <a data-ui="text-link" href={`#${projectPath(projectId)}`} onClick={onReturnToTasks}>返回任务列表</a>
    </div>
    <p className="task-reference">任务编号 <code>{taskId}</code></p>
    {canUseTasks && data.error ? <ErrorBox message={data.error} onRetry={refresh} /> : task ?
      <TaskCard task={task} projectId={projectId} refresh={refresh} readOnly={!canUseTasks} /> :
      canUseTasks ? <p role="status">正在读取任务…</p> : <ErrorBox message="本项目未找到此任务。" onRetry={refresh} />}
  </section>
}

export function ProjectDetail({ id, taskId, epoch, candidateVersion, inputFormats, pdfStatus, mineruStatus,
  canImport, canUseTasks, TaskCard, DocumentCard, captureRouteVisit }) {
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
      : result.document?.id ? documentPath(result.document.id) : null
    if (!target) throw new Error('导入结果缺少任务编号。请刷新项目查看记录。')
    if (isCurrent()) navigate(target)
    refresh()
  }
  const unavailable = data.error ? <ErrorBox message={data.error} onRetry={refresh} />
    : !data.value ? <p role="status">正在读取项目…</p> : null
  if (unavailable) return <main className="project-space project-detail" aria-label="项目详情">
    <a data-ui="text-link" className="project-back" href="#/projects"><Icon name="back" />全部项目</a>
    {unavailable}
  </main>

  const { project, tasks, documents } = data.value
  const otherTasks = taskId ? tasks.filter(task => task.id !== taskId) : tasks
  return <main className="project-space project-detail" aria-labelledby="project-detail-title">
    <header className="project-heading">
      <a data-ui="text-link" className="project-back" href="#/projects"><Icon name="back" />全部项目</a>
      <div className="project-name">
        <h1 id="project-detail-title">{project.title}</h1>
        <Button variant="quiet" onClick={refresh}>刷新</Button>
      </div>
    </header>
    <section className="project-section" aria-label="项目文档">
      <h2 className="project-section-title">文档</h2>
      {documents.length ? <div className="doc-grid">{documents.map(doc =>
        <DocumentCard key={doc.id} doc={doc} />)}</div> : <p className="muted">暂无文档。</p>}
      <div className="project-ingest">
        <section aria-label="导入文档">
          <h3>导入文档</h3>
          {canImport ? <Upload compact projectId={id} inputFormats={inputFormats} pdfStatus={pdfStatus} mineruStatus={mineruStatus}
            captureRouteVisit={captureRouteVisit} onDone={imported} /> : <p className="muted">当前配置下，文档导入不可用。</p>}
        </section>
        <section aria-label="加入已有文档">
          <h3>加入已有文档</h3>
          <ProjectDocumentJoin projectId={id} candidateVersion={candidateVersion} onJoined={refresh} onRefresh={refresh} />
        </section>
      </div>
    </section>
    <section className="project-section" aria-label="项目任务">
      <h2 ref={taskHeading} className="project-section-title" tabIndex={-1}>任务与恢复</h2>
      {taskId && <ProjectTask key={taskId} projectId={id} taskId={taskId} epoch={`${epoch}:${tick}`}
        TaskCard={TaskCard} refresh={refresh} canUseTasks={canUseTasks}
        historicalTask={!canUseTasks ? tasks.find(task => task.id === taskId) : undefined}
        onReturnToTasks={returnToTasks} />}
      {taskId && otherTasks.length > 0 && <h3>其他任务</h3>}
      {otherTasks.length ? <div className="task-grid">{otherTasks.map(task =>
        <TaskCard key={task.id} task={task} projectId={id} refresh={refresh} readOnly={!canUseTasks} />)}</div>
        : !taskId && <p className="muted">暂无任务。</p>}
    </section>
  </main>
}
