import React, { useRef, useState } from 'react'
import { resourcePolicy } from '../src/resource-policy.mjs'
import { api } from './client.mjs'
import { Button, ErrorBox, Icon, Select } from './ui.jsx'

export function Upload({ onDone, compact = false, welcome = false, inputFormats = [], pdfStatus, mineruStatus, projectId, captureRouteVisit, confirmUpload = false, projectOptions = [] }) {
  const input = useRef()
  const submitting = useRef(false)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploadingFormat, setUploadingFormat] = useState(null)
  const [error, setError] = useState('')
  const [language, setLanguage] = useState('en')
  const [background, setBackground] = useState(false)
  const [pendingFile, setPendingFile] = useState(null)
  const [chosenProject, setChosenProject] = useState('')
  const missingProject = !projectId && !!chosenProject && !projectOptions.some(project => project.id === chosenProject)
  const targetProject = projectId || chosenProject
  function offer(file) {
    if (!file || submitting.current) return
    if (!confirmUpload) return upload(file)
    if (input.current) input.current.value = ''
    setError('')
    setChosenProject('')
    setPendingFile(file)
  }

  const pdfEnabled = inputFormats.includes('pdf')
  const supported = pdfEnabled ? 'TXT、Markdown 或 PDF' : 'TXT 或 Markdown'

  async function upload(file) {
    // Release the native picker even when validation returns before network work.
    if (input.current) input.current.value = ''
    if (!file || submitting.current || missingProject) return
    const format = file.name.toLowerCase().endsWith('.md')
      ? 'md'
      : file.name.toLowerCase().endsWith('.txt')
        ? 'txt'
        : pdfEnabled && file.name.toLowerCase().endsWith('.pdf')
          ? 'pdf'
          : null
    if (!format) {
      setError(`目前支持 ${supported} 文件。`)
      return
    }
    if (format === 'pdf' && !['en', 'zh', 'zh-CN', 'zh-Hans'].includes(language)) {
      setError('PDF 来源仅支持英文或简体中文。')
      return
    }
    if (file.size > resourcePolicy.uploadFileBytes) {
      setError('文件超过当前接口的 7 MB 上传限额。')
      return
    }
    const isCurrent = captureRouteVisit?.()
    submitting.current = true
    setBusy(true)
    setUploadingFormat(format)
    setError('')
    try {
      const contentBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject(new Error('文件读取失败'))
        reader.readAsDataURL(file)
      })
      const result = await api('/documents/import', {
        method: 'POST',
        body: {
          contentBase64,
          format,
          language,
          title: file.name,
          sourceId: `upload:${file.name}`,
          ...(targetProject ? { projectId: targetProject, background: true } : background ? { background: true } : {}),
        },
        timeout: 300000,
      })
      setPendingFile(null)
      onDone?.(result, isCurrent, targetProject)
    } catch (e) {
      setError(e.message)
    } finally {
      submitting.current = false
      setBusy(false)
      setUploadingFormat(null)
      if (input.current) input.current.value = ''
    }
  }

  return (
    <>
      <div
        data-ui="drop"
        className={`upload ${drag ? 'over' : ''} ${welcome ? 'welcome-upload' : ''}`}
        onDragEnter={e => {
          e.preventDefault()
          setDrag(true)
        }}
        onDragOver={e => e.preventDefault()}
        onDragLeave={e => {
          e.preventDefault()
          setDrag(false)
        }}
        onDrop={e => {
          e.preventDefault()
          setDrag(false)
          offer(e.dataTransfer.files[0])
        }}
      >
        <div className="upload-icon"><Icon name="import" /></div>
        <div>
          <strong>将文档拖到这里</strong>
          <p>
            {busy
              ? uploadingFormat === 'pdf'
                ? '正在导入并解析 PDF…'
                : '正在导入文档…'
              : `${supported} · 最大 7 MB${pdfEnabled ? '' : ' · 文本须为 UTF-8'}`}
          </p>
          {pdfEnabled && (
            <p className="hint">
              PDF 提供英文→中文、简体中文→英文路由（中文→英文版面待实机核验）；请选择实际原文语言。
            </p>
          )}
        </div>
        <Button variant={welcome ? 'primary' : 'secondary'} busy={busy} onClick={() => input.current?.click()}>
          选择文件
        </Button>
        <input
          ref={input}
          type="file"
          accept={
            pdfEnabled
              ? '.txt,.md,.pdf,text/plain,text/markdown,application/pdf'
              : '.txt,.md,text/plain,text/markdown'
          }
          hidden
          onChange={e => offer(e.target.files[0])}
        />
      </div>
      {confirmUpload && pendingFile && <div className="upload-pending-file" role="status">{pendingFile.name}</div>}
      {(!confirmUpload || pendingFile) && <>
      <div className={`upload-options ${compact ? 'upload-compact' : ''}`} role="group" aria-label="导入选项">
        <label className="upload-language">
          原文{' '}
          <Select value={language} onChange={e => setLanguage(e.target.value)}>
            <option value="en">English</option>
            <option value="zh">中文</option>
          </Select>
        </label>
        {confirmUpload && <label>导入到{' '}
          <Select value={targetProject} onChange={event => setChosenProject(event.target.value)} disabled={busy}>
            <option value="">独立文档</option>
            {missingProject && <option value={chosenProject} disabled>所选项目已不可用</option>}
            {projectOptions.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
          </Select>
        </label>}
        <label className="option"><input data-ui="checkbox" type="checkbox" checked={Boolean(targetProject) || background} disabled={Boolean(targetProject)}
          onChange={e => setBackground(e.target.checked)} />后台导入</label>
      </div>
      {confirmUpload && <>
        {missingProject && <p role="status">所选项目已不可用，请重新选择导入位置。</p>}
        <div className="row upload-confirm">
          <Button busy={busy} disabled={missingProject} onClick={() => upload(pendingFile)}>导入</Button>
          <Button variant="quiet" disabled={busy} onClick={() => { setPendingFile(null); setError('') }}>取消</Button>
        </div>
      </>}
      </>}
      {pdfStatus && (
        <p className={`pdf-component-status ${pdfStatus.state}`} role="status">
          {pdfStatus.state === 'ready'
            ? 'PDF 组件已验证'
            : pdfStatus.state === 'unavailable'
              ? 'PDF 组件不可用'
              : 'PDF 组件已配置，首次处理时验证'}
          {pdfStatus.state === 'unavailable' && pdfStatus.message
            ? `：${pdfStatus.message}`
            : ''}
        </p>
      )}
      {mineruStatus && (
        <p className={`pdf-component-status ${mineruStatus.state}`} role="status">
          {mineruStatus.state === 'ready'
            ? 'MinerU 解析组件已验证'
            : mineruStatus.state === 'unavailable'
              ? 'MinerU 解析组件不可用'
              : 'MinerU 解析组件已配置，首次处理时验证'}
          {mineruStatus.state === 'unavailable' && mineruStatus.message
            ? `：${mineruStatus.message}`
            : ''}
        </p>
      )}
      <ErrorBox message={error} />
    </>
  )
}
