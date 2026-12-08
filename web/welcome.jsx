import React, { useEffect, useState } from 'react'
import { allPages } from './client.mjs'
import { documentPath, navigate, openImported, projectPath, projectTaskPath, taskPath } from './navigation.mjs'
import { Upload } from './document-upload.jsx'
import { ErrorBox, fmt, Icon, kindNames, status, useRemote } from './ui.jsx'
import './welcome.css'

function Bridge({ water }) {
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const changed = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  return <div className="welcome-landscape" data-water={water} data-visible={visible} aria-hidden="true">
    <div className="bridge-art">
      {water !== 'off' && <>
        <span className="ripple ripple-one">~ · ∼</span>
        <span className="ripple ripple-two">∼ · ~</span>
        {water === 'many' && <span className="ripple ripple-three">~ ∼ ·</span>}
      </>}
    </div>
  </div>
}

function RecentList({ title, href, link, children }) {
  return <section className="welcome-list">
    <div className="welcome-section-head"><h2>{title}</h2><a data-ui="text-link" href={href}>{link}<Icon name="next" /></a></div>
    {children}
  </section>
}

export function Welcome({ epoch, capabilities, tasks, documents, water, projects, captureRouteVisit }) {
  const hasDocs = capabilities?.features?.includes('documents')
  const hasTasks = capabilities?.features?.includes('tasks')
  const hasProjects = capabilities?.features?.includes('projects')
  const fallbackProjects = useRemote(() => hasProjects && !projects ? allPages('/projects') : Promise.resolve([]),
    [hasProjects, Boolean(projects)])
  const projectList = projects ?? fallbackProjects.value ?? []
  const recentProjects = [...projectList].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4)
  const fallbackEpoch = documents ? null : epoch
  const initialDocs = useRemote(() => hasDocs && !documents ? allPages('/documents') : Promise.resolve([]),
    [hasDocs, fallbackEpoch])
  const docs = documents ? { value: documents } : initialDocs
  const recent = [...(docs.value || [])].sort((a, b) => Date.parse(b.importedAt) - Date.parse(a.importedAt)).slice(0, 4)
  const activity = [...(tasks.value || [])]
    .filter(t => t.kind === 'import' || ['queued', 'running', 'paused'].includes(t.state))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 3)
  const canImport = capabilities?.operations?.find(op => op.id === 'importDocument')?.available ?? hasDocs
  return <main className="welcome-page" aria-label="主页">
    <Bridge water={water} />
    <div className="welcome-work">
      {!capabilities ? <p role="status">正在读取工作空间…</p> : <>
        <nav className="welcome-shortcuts" aria-label="开始工作">
          <a data-ui="secondary" href="#/translate"><Icon name="doc" />文本翻译</a>
          {hasProjects && <a data-ui="secondary" href="#/projects?new=1"><Icon name="book" />新建项目</a>}
        </nav>
        {canImport && <section aria-label="导入文档">
          <Upload inputFormats={capabilities.inputFormats} captureRouteVisit={captureRouteVisit}
            confirmUpload projectOptions={hasProjects ? projectList : []}
            onDone={(result, isCurrent, projectId) => {
              if (isCurrent && !isCurrent()) return
              if (projectId && result.taskId) navigate(projectTaskPath(projectId, result.taskId))
              else openImported(result)
            }} welcome />
        </section>}
        {hasProjects && <RecentList title="最近更新的项目" link="全部项目" href="#/projects">
          {fallbackProjects.error && !projects ? <ErrorBox message={fallbackProjects.error} /> : recentProjects.length ?
            <ul>{recentProjects.map(project =>
              <li key={project.id}><a data-ui="document" className="welcome-row" href={`#${projectPath(project.id)}`}>
                <span className="row-icon"><Icon name="book" /></span>
                <span className="row-copy"><strong>{project.title}</strong></span><Icon name="next" />
              </a></li>)}</ul> : <p className="list-empty">{!projects && fallbackProjects.loading ? '正在读取项目…' : '暂无项目'}</p>}
        </RecentList>}
        {hasDocs && <RecentList title="最近文档" link="全部文档" href="#/documents">
          {docs.error ? <ErrorBox message={docs.error} /> : recent.length ? <ul>{recent.map(doc =>
            <li key={doc.id}><a data-ui="document" className="welcome-row" href={`#${documentPath(doc.id)}`}>
              <span className="row-icon"><Icon name="doc" /></span>
              <span className="row-copy"><strong>{doc.title}</strong>
                <small>{doc.format?.toUpperCase()} · {doc.unitCount} 个单位</small></span>
              <time dateTime={doc.importedAt}>{fmt(doc.importedAt)}</time><Icon name="next" />
            </a></li>)}</ul>
            : <p className="list-empty">{docs.loading ? '正在读取文档…' : '暂无文档'}</p>}
        </RecentList>}
        {hasTasks && <RecentList title="任务记录" link="全部任务" href="#/tasks">
          {tasks.error ? <ErrorBox message={tasks.error} /> : activity.length ? <ul>{activity.map(task =>
            <li key={task.id}><a data-ui="menu-item" className="welcome-row" href={`#${hasProjects && task.projectId ? projectTaskPath(task.projectId, task.id) : taskPath(task.id)}`}>
              <span className="row-icon"><Icon name="history" /></span>
              <span className="row-copy"><strong>{task.label || kindNames[task.kind] || task.kind}</strong>
                <small>{kindNames[task.kind]} · {fmt(task.createdAt)}</small></span>
              {status(task.state)}<Icon name="next" />
            </a></li>)}</ul>
            : <p className="list-empty">{tasks.loading ? '正在读取任务…' : '暂无近期任务'}</p>}
        </RecentList>}
      </>}
    </div>
  </main>
}
