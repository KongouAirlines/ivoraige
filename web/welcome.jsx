import { pdfPluginPath } from './settings-navigation.mjs'
import React, { useEffect, useState } from 'react'
import { allPages } from './client.mjs'
import { documentPath, openImported, taskPath } from './navigation.mjs'
import { Upload } from './document-upload.jsx'
import { ErrorBox, fmt, Icon, kindNames, Select, status, useRemote } from './ui.jsx'
import { readPreference, writePreference } from './preferences.mjs'
import './welcome.css'

function Bridge() {
  const [water, setWater] = useState(() => readPreference('ivoraige.bridge-water') || 'little')
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const changed = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  return <div className="bridge-art" data-water={water} data-visible={visible}>
    <div className="bridge-plate" aria-hidden="true">
      <span className="ripple ripple-one">~ · ∼</span>
      <span className="ripple ripple-two">∼ · ~</span>
      {water === 'many' && <span className="ripple ripple-three">~ ∼ ·</span>}
    </div>
    <label className="water-choice">水纹
      <Select value={water} onChange={event => {
        setWater(event.target.value)
        writePreference('ivoraige.bridge-water', event.target.value)
      }}>
        <option value="off">关闭</option><option value="little">少量</option><option value="many">丰富</option>
      </Select>
    </label>
  </div>
}

function RecentList({ title, href, link, children }) {
  return <section className="welcome-list">
    <div className="welcome-section-head"><h2>{title}</h2><a data-ui="text-link" href={href}>{link}<Icon name="next" /></a></div>
    {children}
  </section>
}

export function Welcome({ epoch, capabilities, tasks, documents }) {
  const hasDocs = capabilities?.features?.includes('documents')
  const hasTasks = capabilities?.features?.includes('tasks')
  const fallbackEpoch = documents ? null : epoch
  const initialDocs = useRemote(() => hasDocs && !documents ? allPages('/documents') : Promise.resolve([]),
    [hasDocs, fallbackEpoch])
  const docs = documents ? { value: documents } : initialDocs
  const recent = [...(docs.value || [])].sort((a, b) => Date.parse(b.importedAt) - Date.parse(a.importedAt)).slice(0, 4)
  const activity = [...(tasks.value || [])]
    .filter(t => t.kind === 'import' || ['queued', 'running', 'paused'].includes(t.state))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 3)
  const [pdfHelp, setPdfHelp] = useState(() => readPreference('ivoraige.0.1.0.pdf-onboarding-dismissed') !== '1')
  return <main className="welcome-page">
    <section className="welcome-intro" aria-labelledby="welcome-heading">
      <div className="welcome-intro-copy">
        <span className="workspace-caption"><span />本地工作空间</span>
        <h1 id="welcome-heading">翻译工作台</h1>
        <p>导入原文，逐段翻译与审校。</p>
      </div>
      <Bridge />
    </section>
    <div className="welcome-work">
      {!capabilities ? <p role="status">正在读取工作空间…</p> : <>
        {!hasDocs && !hasTasks && <p role="status">此工作空间尚未启用文档或任务。</p>}
        {hasDocs && <section aria-labelledby="import-heading">
          <h2 id="import-heading">导入文档</h2>
          <Upload inputFormats={capabilities.inputFormats} onDone={openImported} welcome
            pdfStatus={capabilities.components?.babeldoc} mineruStatus={capabilities.components?.mineru} />
        </section>}
        {hasDocs && <RecentList title="最近文档" link="全部文档" href="#/documents">
          {docs.error ? <ErrorBox message={docs.error} /> : recent.length ? <ul>{recent.map(doc =>
            <li key={doc.id}><a data-ui="document" className="welcome-row" href={`#${documentPath(doc.id)}`}>
              <span className="row-icon"><Icon name="doc" /></span>
              <span className="row-copy"><strong>{doc.title}</strong>
                <small>{doc.format?.toUpperCase()} · {doc.unitCount} 个单位</small></span>
              <time dateTime={doc.importedAt}>{fmt(doc.importedAt)}</time><Icon name="next" />
            </a></li>)}</ul>
            : <p className="list-empty">{docs.loading ? '正在读取文档…' : '导入第一份文档后，可从这里继续审校。'}</p>}
        </RecentList>}
        {hasTasks && <RecentList title="任务记录" link="全部任务" href="#/tasks">
          {tasks.error ? <ErrorBox message={tasks.error} /> : activity.length ? <ul>{activity.map(task =>
            <li key={task.id}><a data-ui="menu-item" className="welcome-row" href={`#${taskPath(task.id)}`}>
              <span className="row-icon"><Icon name="history" /></span>
              <span className="row-copy"><strong>{task.label || kindNames[task.kind] || task.kind}</strong>
                <small>{kindNames[task.kind]} · {fmt(task.createdAt)}</small></span>
              {status(task.state)}<Icon name="next" />
            </a></li>)}</ul>
            : <p className="list-empty">{tasks.loading ? '正在读取任务…' : '后台任务的进度和结果会保存在这里。'}</p>}
        </RecentList>}
        {hasDocs && !docs.loading && !docs.error && recent.length === 0 && pdfHelp &&
          capabilities.features.includes('component-installation') && !capabilities.inputFormats?.includes('pdf') &&
          <aside className="quiet-panel welcome-setup">
            <p>PDF 组件按需安装。</p>
            <div>{capabilities.settingsPages?.some(page => page.id === 'models') && <a data-ui="text-link" href="#/settings/models">配置模型</a>}<a data-ui="text-link" href={`#${pdfPluginPath}`}>安装 PDF</a>
              <button data-ui="quiet" onClick={() => {
                setPdfHelp(false)
                writePreference('ivoraige.0.1.0.pdf-onboarding-dismissed', '1')
              }}>稍后设置</button></div>
            {capabilities.dataDirectory && <details><summary>数据目录</summary>{capabilities.dataDirectory}</details>}
          </aside>}
      </>}
    </div>
  </main>
}
