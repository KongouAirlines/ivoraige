import { useLocale } from './interface-locale.jsx'
import React, { useRef, useState } from 'react'
import { resourcePolicy } from '../src/resource-policy.mjs'
import { api } from './client.mjs'
import { Button, ErrorBox, Icon, Select } from './ui.jsx'

export function Upload({ onDone, compact = false, welcome = false, capabilities, inputFormats = [], pdfStatus, mineruStatus, projectId, captureRouteVisit, confirmUpload = false, projectOptions = [] }) {
  const { t } = useLocale()
  const input = useRef()
  const submitting = useRef(false)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploadingFormat, setUploadingFormat] = useState(null)
  const [error, setError] = useState('')
  const [language, setLanguage] = useState('en')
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
  const pdfSources = (capabilities?.plugins ?? []).filter(plugin =>
    plugin.category?.toLowerCase() === 'pdf' && plugin.enabled && plugin.readiness !== 'unavailable')
  const [chosenSource, setChosenSource] = useState('')
  const preferred = pdfSources.find(source => source.preferredForImport) ?? pdfSources[0]
  const pdfSource = chosenSource || preferred?.id
  const missingSource = chosenSource && !pdfSources.some(source => source.id === chosenSource)
  const binaryLimit = capabilities?.resourceLimits?.binaryImportBytes
  const pdfLimit = Number.isSafeInteger(binaryLimit) && binaryLimit > resourcePolicy.uploadFileBytes
    ? Math.min(resourcePolicy.binaryImportBytes, binaryLimit) : resourcePolicy.uploadFileBytes
  const pdfMiB = Math.floor(pdfLimit / (1024 * 1024))
  const supported = pdfEnabled ? t('TXT, Markdown or PDF') : t('TXT or Markdown')

  async function upload(file) {
    // Release the native picker even when validation returns before network work.
    if (input.current) input.current.value = ''
    if (!file || submitting.current || !targetProject || missingProject) return
    const format = file.name.toLowerCase().endsWith('.md')
      ? 'md'
      : file.name.toLowerCase().endsWith('.txt')
        ? 'txt'
        : pdfEnabled && file.name.toLowerCase().endsWith('.pdf')
          ? 'pdf'
          : null
    if (!format) {
      setError(t('Supported files: {formats}.', { formats: supported }))
      return
    }
    if (format === 'pdf' && !['en', 'zh', 'zh-CN', 'zh-Hans'].includes(language)) {
      setError('PDF sources must be in English or Simplified Chinese.')
      return
    }
    if (format === 'pdf' && missingSource) {
      setError(t('The selected PDF parser is unavailable. Choose another parser.'))
      return
    }
    if (file.size > (format === 'pdf' ? pdfLimit : resourcePolicy.uploadFileBytes)) {
      setError(format === 'pdf' && pdfLimit > resourcePolicy.uploadFileBytes
        ? t('This PDF exceeds the {size} MiB upload limit.', { size: pdfMiB })
        : 'This file exceeds the 7 MB upload limit.')
      return
    }
    const isCurrent = captureRouteVisit?.()
    submitting.current = true
    setBusy(true)
    setUploadingFormat(format)
    setError('')
    try {
      const binary = format === 'pdf' && file.size > resourcePolicy.uploadFileBytes
      const contentBase64 = binary ? undefined : await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject(new Error('Could not read the file'))
        reader.readAsDataURL(file)
      })
      const result = await api('/documents/import', {
        method: 'POST',
        body: {
          contentBase64,
          ...(format === 'pdf' && pdfSource ? { adapterId: pdfSource } : {}),
          format,
          language,
          title: file.name,
          sourceId: `upload:${file.name}`,
          projectId: targetProject, background: true,
        },
        ...(binary ? { file } : {}),
        timeout: 300000,
      })
      setPendingFile(null)
      onDone?.(result, isCurrent, targetProject)
    } catch (e) {
      setError(e)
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
          <strong>{t('Drop a document here')}</strong>
          <p>
            {busy
              ? uploadingFormat === 'pdf'
                ? t('Importing and parsing PDF…')
                : t('Importing document…')
              : pdfEnabled && pdfLimit > resourcePolicy.uploadFileBytes
                ? t('PDF up to {size} MiB · TXT and Markdown up to 7 MiB', { size: pdfMiB })
                : t(pdfEnabled ? '{formats} · Up to 7 MB' : '{formats} · Up to 7 MB · UTF-8 text', { formats: supported })}
          </p>
          {pdfEnabled && (
            <p className="hint">
              {t('Choose the PDF source language. English to Chinese and Simplified Chinese to English are available. Layout for the latter is awaiting device verification.')}
            </p>
          )}
        </div>
        <Button variant={welcome ? 'primary' : 'secondary'} busy={busy} onClick={() => input.current?.click()}>
          {t('Choose file')}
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
      <div className={`upload-options ${compact ? 'upload-compact' : ''}`} role="group" aria-label={t('Import options')}>
        <label className="upload-language">
          {t('Source')}{' '}
          <Select value={language} onChange={e => setLanguage(e.target.value)}>
            <option value="en">English</option>
            <option value="zh">{t('Chinese')}</option>
          </Select>
        </label>
        {pdfEnabled && (pdfSources.length > 1 || missingSource) &&
          (!pendingFile || /\.pdf$/i.test(pendingFile.name)) && <label className="upload-parser">
            {t('PDF parser')}{' '}
            <Select value={pdfSource} onChange={event => setChosenSource(event.target.value)} disabled={busy}>
              {missingSource && <option value={chosenSource} disabled>{t('Parser unavailable')}</option>}
              {pdfSources.map(source => <option key={source.id} value={source.id}>{source.label}</option>)}
            </Select>
          </label>}
        {confirmUpload && <label>{t('Import into')}{' '}
          <Select value={targetProject} onChange={event => setChosenProject(event.target.value)} disabled={busy}>
            <option value="" disabled>{t('Choose project')}</option>
            {missingProject && <option value={chosenProject} disabled>{t('Selected project unavailable')}</option>}
            {projectOptions.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
          </Select>
        </label>}

      </div>
      {confirmUpload && <>
        {missingProject && <p role="status">{t('The selected project is unavailable. Choose another project.')}</p>}
        <div className="row upload-confirm">
          <Button busy={busy} disabled={!targetProject || missingProject} onClick={() => upload(pendingFile)}>{t('Import')}</Button>
          <Button variant="quiet" disabled={busy} onClick={() => { setPendingFile(null); setError('') }}>{t('Cancel')}</Button>
        </div>
      </>}
      </>}
      {pdfStatus && (
        <p className={`pdf-component-status ${pdfStatus.state}`} role="status">
          {pdfStatus.state === 'ready'
            ? t('PDF component verified')
            : pdfStatus.state === 'unavailable'
              ? t('PDF component unavailable')
              : t('PDF component configured. It will be verified on first use.')}
          {pdfStatus.state === 'unavailable' && pdfStatus.message
            ? `：${pdfStatus.message}`
            : ''}
        </p>
      )}
      {mineruStatus && (
        <p className={`pdf-component-status ${mineruStatus.state}`} role="status">
          {mineruStatus.state === 'ready'
            ? t('MinerU parser verified')
            : mineruStatus.state === 'unavailable'
              ? t('MinerU parser unavailable')
              : t('MinerU parser configured. It will be verified on first use.')}
          {mineruStatus.state === 'unavailable' && mineruStatus.message
            ? `：${mineruStatus.message}`
            : ''}
        </p>
      )}
      <ErrorBox message={error} />
    </>
  )
}
