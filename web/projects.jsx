import React, { useEffect, useRef, useState } from 'react'
import { api, allPages } from './client.mjs'
import { documentPath, navigate, projectPath, projectTaskPath } from './navigation.mjs'
import { Upload } from './document-upload.jsx'
import { ProjectDocumentJoin } from './project-document-join.jsx'
import { Button, Empty, ErrorBox, fmt, Icon, useRemote } from './ui.jsx'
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
  return <main className="page projects-page">
    <div className="page-head"><div><h1>项目</h1><p>按项目继续导入和审校。</p></div></div>
    <form className="project-create" onSubmit={create}>
      <label htmlFor="project-title">项目名称</label>
      <div className="row"><input ref={titleInput} id="project-title" data-ui="input" value={title} maxLength={160}
        required onChange={event => setTitle(event.target.value)} disabled={busy} />
      <Button type="submit" busy={busy} disabled={!title.trim()}>创建项目</Button></div>
    </form>
    <ErrorBox message={error} />
    <ErrorBox message={projects.error} onRetry={() => setTick(value => value + 1)} />
    {!projects.value ? projects.loading && <p role="status">正在读取项目…</p> : projects.value.length ?
      <ul className="project-list">{[...projects.value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(project =>
        <li key={project.id}><a data-ui="document" href={`#${projectPath(project.id)}`}>
          <strong>{project.title}</strong><time dateTime={project.updatedAt}>{fmt(project.updatedAt)}</time><Icon name="next" />
        </a></li>)}</ul> : !projects.error && <Empty title="还没有项目" detail="在上方创建项目。" />}
  </main>
}

function ProjectTask({ projectId, taskId, epoch, TaskCard, refresh, canUseTasks, historicalTask }) {
  const data = useRemote(() => canUseTasks
    ? api(`/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`)
    : Promise.resolve(null),
    [projectId, taskId, epoch, canUseTasks])
  const task = canUseTasks ? data.value?.task : historicalTask
  return <section className="task-detail" aria-label="任务详情">
    <h2>任务详情</h2><p className="task-reference">任务编号 <code>{taskId}</code></p>
    {canUseTasks && data.error ? <ErrorBox message={data.error} onRetry={refresh} /> : task ?
      <TaskCard task={task} projectId={projectId} refresh={refresh} readOnly={!canUseTasks} /> :
      canUseTasks ? <p role="status">正在读取任务…</p> : <ErrorBox message="本项目未找到此任务。" onRetry={refresh} />}
  </section>
}

export function ProjectDetail({ id, taskId, epoch, candidateVersion, inputFormats, pdfStatus, mineruStatus,
  canImport, canUseTasks, TaskCard, DocumentCard, captureRouteVisit }) {
  const [tick, setTick] = useState(0)
  const base = `/projects/${encodeURIComponent(id)}`
  const data = useRemote(async () => {
    const [{ project }, tasks, documents] = await Promise.all([
      api(base), allPages(`${base}/tasks`), allPages(`${base}/documents`),
    ])
    return { project, tasks, documents }
  }, [id, epoch, tick, taskId])
  const refresh = () => setTick(value => value + 1)
  const imported = (result, isCurrent) => {
    const target = result.taskId ? projectTaskPath(id, result.taskId)
      : result.document?.id ? documentPath(result.document.id) : null
    if (!target) throw new Error('导入结果缺少任务编号。请刷新项目查看记录。')
    if (isCurrent()) navigate(target)
    refresh()
  }
  return <main className="page project-detail">
    <a data-ui="quiet" href="#/projects"><Icon name="back" />项目</a>
    {data.error ? <ErrorBox message={data.error} onRetry={refresh} /> : !data.value ?
      <p role="status">正在读取项目…</p> : <>
      <div className="page-head"><h1>{data.value.project.title}</h1><Button variant="quiet" onClick={refresh}>刷新</Button></div>
      {canImport ? <Upload compact projectId={id} inputFormats={inputFormats} pdfStatus={pdfStatus} mineruStatus={mineruStatus}
        captureRouteVisit={captureRouteVisit} onDone={imported} /> : <p>当前配置下，文档导入不可用。</p>}
      <section aria-label="加入已有文档"><h2>加入已有文档</h2>
        <ProjectDocumentJoin key={id} projectId={id} candidateVersion={candidateVersion} onJoined={refresh} onRefresh={refresh} />
      </section>
      {taskId && <ProjectTask key={taskId} projectId={id} taskId={taskId} epoch={`${epoch}:${tick}`}
        TaskCard={TaskCard} refresh={refresh} canUseTasks={canUseTasks}
        historicalTask={!canUseTasks ? data.value.tasks.find(task => task.id === taskId) : undefined} />}
      <section aria-label="项目任务"><h2>{taskId ? '其他任务' : '任务'}</h2>
        {data.value.tasks.some(task => task.id !== taskId) ? <div className="task-grid">{data.value.tasks.filter(task => task.id !== taskId).map(task =>
          <TaskCard key={task.id} task={task} projectId={id} refresh={refresh} readOnly={!canUseTasks} />)}</div> : <p>{taskId ? '没有其他任务。' : '还没有任务。'}</p>}
      </section>
      <section aria-label="项目文档"><h2>文档</h2>
        {data.value.documents.length ? <div className="doc-grid">{data.value.documents.map(doc =>
          <DocumentCard key={doc.id} doc={doc} />)}</div> : <p>导入成功后，文档会显示在这里。</p>}
      </section>
    </>}
  </main>
}
