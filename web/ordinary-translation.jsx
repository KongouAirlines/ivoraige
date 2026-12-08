import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, allPages, query } from './client.mjs'
import { ownerFetch } from './host-session.mjs'
import { documentPath, taskPath } from './navigation.mjs'
import { ProjectDocumentJoin } from './project-document-join.jsx'
import { resourcePolicy } from '../src/resource-policy.mjs'
import { defaultTranslationLanguages, translationLanguages } from '../src/translation-languages.mjs'
import { Button, ErrorBox, Select, status, useRemote } from './ui.jsx'
import { SettingRow, SettingSwitch } from './settings-row.jsx'
import { modelReference, serviceKey, translationServiceChoices, translationServiceLabel } from './translation-service-preferences.mjs'
import './ordinary-translation.css'

const active = new Set(['queued', 'running', 'paused'])
const enc = encodeURIComponent
const post = (path, body) => api(path, { method: 'POST', body })
function savedDraft(detail, history = []) {
  if (!detail?.draft) return null
  if (detail.draft.origin === 'human') return detail.draft
  // A new machine candidate must not replace a newer saved human draft in the editor.
  const acceptedAt = detail.accepted ? history.findIndex(row => row.id === detail.accepted.id) : -1
  if (detail.accepted && acceptedAt < 0) return null
  return history.slice(acceptedAt + 1).findLast(row => row.origin === 'human') ?? null
}
const visibleText = (detail, history) => savedDraft(detail, history)?.text ?? detail?.accepted?.text ?? ''
const paragraphs = text => text.split(/\r\n|\r|\n/).reduce((parts, line) => {
  if (!line.trim()) {
    if (parts.at(-1)) parts.push('')
  } else parts[parts.length - 1] += (parts.at(-1) ? '\n' : '') + line
  return parts
}, ['']).map(part => part.trim()).filter(Boolean)


function readSession(domain) {
  if (!domain) return null
  try {
    const data = JSON.parse(sessionStorage.getItem('ivoraige.u01.' + domain))
    return data && typeof data.docId === 'string' && typeof data.sourceLang === 'string' &&
      typeof data.targetLang === 'string' && (!data.taskId || typeof data.taskId === 'string') ? data : null
  } catch { return null }
}

async function detailFor(docId, unitId, targetLang) {
  return api('/units/' + enc(unitId) + query({ targetLang, docId }))
}

function encodeText(text) {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length > resourcePolicy.uploadFileBytes) throw new Error('原文超过当前文本导入大小限制。')
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x4000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000))
  return btoa(binary)
}

function Change({ before, after }) {
  const a = Array.from(before), b = Array.from(after)
  let start = 0, end = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start &&
    a[a.length - end - 1] === b[b.length - end - 1]) end++
  const middle = chars => chars.slice(start, chars.length - end).join('')
  return <div className="ordinary-panels ordinary-diff">
    <div><strong>修改前</strong><pre>{a.slice(0, start).join('')}<del>{middle(a)}</del>{a.slice(a.length - end).join('')}</pre></div>
    <div><strong>修改后</strong><pre>{b.slice(0, start).join('')}<ins>{middle(b)}</ins>{b.slice(b.length - end).join('')}</pre></div>
  </div>
}

async function generate(path, body, signal) {
  const response = await ownerFetch('/api/ordinary/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', signal,
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error?.message ?? '无法取得候选译文。')
  if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('模型未返回可用候选。')
  return data.text
}

function errorText(error) {
  return error?.message ?? String(error)
}

export function OrdinaryTranslation({ capabilities, dataDomainRef, settingsVersion, projectCandidateVersion,
  settings, servicePreference, servicePreferenceLoading, servicePreferenceError,
  updateServicePreference, previewSettingsTarget, interactive = true }) {
  const [saved] = useState(() => readSession(dataDomainRef))
  const [session, setSession] = useState(saved)
  const [source, setSource] = useState('')
  const [sourceLang, setSourceLang] = useState(saved?.sourceLang ?? defaultTranslationLanguages.source)
  const [targetLang, setTargetLang] = useState(saved?.targetLang ?? defaultTranslationLanguages.target)
  const [languageReady, setLanguageReady] = useState(Boolean(saved))
  useEffect(() => {
    if (languageReady || servicePreferenceLoading) return
    // Only seed a new editor; changes made in Settings do not alter this text.
    const pair = servicePreference?.languages ?? defaultTranslationLanguages
    setSourceLang(pair.source)
    setTargetLang(pair.target)
    setLanguageReady(true)
  }, [languageReady, servicePreferenceLoading, servicePreference])
  const [task, setTask] = useState(null)
  const [document, setDocument] = useState(null)
  const [units, setUnits] = useState([])
  const [unitId, setUnitId] = useState('')
  const [detail, setDetail] = useState(null)
  const [history, setHistory] = useState([])
  const [edit, setEdit] = useState('')
  const [manual, setManual] = useState('')
  const [undo, setUndo] = useState(null)
  const [copied, setCopied] = useState('')
  const [modelChoice, setModelChoice] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [retry, setRetry] = useState(0)
  const [loaded, setLoaded] = useState(!saved?.docId)
  const [candidateId, setCandidateId] = useState('')
  const [range, setRange] = useState(null)
  const [instruction, setInstruction] = useState('')
  const [rewrite, setRewrite] = useState(null)
  const [rewriteBusy, setRewriteBusy] = useState(false)
  const rewriteRequest = useRef(null)
  const selectionIdentity = useRef(null)
  const [whole, setWhole] = useState(false)
  const [wholeTick, setWholeTick] = useState(0)
  const formalRef = useRef(null)
  const [previewConsent, setPreviewConsent] = useState(null)
  const [previewPhase, setPreviewPhase] = useState('idle')
  const [previewError, setPreviewError] = useState('')
  const [previewResult, setPreviewResult] = useState(null)
  const [previewReload, setPreviewReload] = useState(0)
  const [composing, setComposing] = useState(false)
  const previewRef = useRef(null)
  const admitted = useRef(false)
  const alive = useRef(false)
  const original = useRef(null)
  const has = id => capabilities?.operations?.some(op => op.id === id && op.available)
  const canGetSettings = has('getSettings')
  const canPreview = has('getOrdinaryPreview') && has('ordinaryPreview')
  const taskId = session?.taskId
  const pending = !!taskId && (!task || active.has(task.state) || (task.state === 'succeeded' && !pollError))
  const running = pending && task?.state !== 'paused'
  const inProgress = !!busy || running
  const differs = Boolean(original.current && (source !== original.current.source || sourceLang !== original.current.sourceLang || targetLang !== original.current.targetLang))
  const unit = units.find(item => item.id === unitId)
  const draft = savedDraft(detail, history)
  const candidate = detail?.draft && detail.draft.origin !== 'human' && detail.draft.id !== candidateId ? detail.draft : null
  const initial = visibleText(detail, history)
  const dirty = Boolean(detail && edit !== initial)
  const output = session?.docId && !differs ? edit : manual
  const permitsOverrides = canGetSettings && capabilities?.features?.includes('translation-run-overrides')
  const runChoices = permitsOverrides ? translationServiceChoices(settings.value) : []
  const defaultModel = settings.value?.selected
  const runModel = runChoices.find(item => item.key === modelChoice)
  const destination = permitsOverrides ? runModel : defaultModel
  const invalidRun = permitsOverrides && (settings.loading || settings.error || !runModel)
  const previewModel = canPreview && !settings.loading && !settings.error ? modelReference(destination) : null
  const previewRequest = previewModel ? JSON.stringify([previewModel.connectionId, previewModel.model, settingsVersion]) : null
  const previewConfig = useRemote(() => previewModel ?
    api('/ordinary/preview' + query(previewModel)).then(value => ({ request: previewRequest, preview: value.preview })) :
    Promise.resolve(null), [previewRequest, previewReload])

  // Latch the preference once per editor visit. Changes from Settings or from
  // other windows apply next time, never to this editor's pending request.
  useEffect(() => {
    if (!permitsOverrides || modelChoice !== null || settings.loading || !settings.value || servicePreferenceLoading) return
    if (servicePreferenceError) { setModelChoice(''); return }
    const preferred = servicePreference.mode === 'fixed' ? servicePreference.fixed : servicePreference.last ?? defaultModel
    setModelChoice(serviceKey(preferred))
  }, [permitsOverrides, modelChoice, settings.loading, settings.value, servicePreferenceLoading, servicePreferenceError, servicePreference, defaultModel])
  const editIdentity = JSON.stringify([session?.docId, unitId, source, sourceLang, targetLang, edit,
    detail?.draft?.id ?? detail?.accepted?.id ?? null, settingsVersion,
    settings.value?.revisions?.routes, settings.value?.revisions?.selected])
  formalRef.current = editIdentity
  const wholeData = useRemote(() => whole && units.length > 1 && session?.docId && !differs
    ? Promise.all(units.map(async item => {
      const row = await detailFor(session.docId, item.id, session.targetLang)
      const list = row.draft && row.draft.origin !== 'human' ?
        await allPages('/units/' + enc(item.id) + '/revisions', { targetLang: session.targetLang }) : []
      return { ...row, visibleText: visibleText(row, list), hasSavedDraft: Boolean(savedDraft(row, list)) }
    }))
    : Promise.resolve(null), [whole, session?.docId, session?.targetLang, units, differs, wholeTick])

  const preview = previewConfig.value?.request === previewRequest ? previewConfig.value?.preview : null
  const previewPolicy = preview && !previewConfig.error && !preview.unavailableReason && preview.destination &&
    previewModel && serviceKey(preview) === serviceKey(previewModel)
    ? JSON.stringify([preview.revision, preview.connectionId, preview.model, preview.destination,
      session?.docId ?? '', sourceLang, targetLang]) : null
  const previewStamp = JSON.stringify([previewPolicy, source])
  previewRef.current = interactive ? previewStamp : null
  const previewEnabled = Boolean(previewPolicy && previewConsent === previewPolicy)
  const previewAvailable = canPreview && !previewConfig.loading && Boolean(previewPolicy)
  const previewSourceOK = sourceLang !== targetLang && source.trim() && source.length <= 16000

  useEffect(() => {
    if (!previewConsent || previewEnabled) return
    setPreviewConsent(null); setPreviewResult(null); setPreviewPhase('paused')
  }, [previewConsent, previewEnabled])

  useEffect(() => {
    setPreviewResult(null)
    if (!interactive || !previewEnabled || !previewAvailable || !previewSourceOK || composing || inProgress || !loaded) return
    const controller = new AbortController()
    const stamp = previewStamp
    setPreviewPhase('scheduled')
    const timer = setTimeout(async () => {
      if (controller.signal.aborted || previewRef.current !== stamp) return
      setPreviewPhase('loading')
      try {
        const timeout = AbortSignal.timeout(60000)
        const text = await generate('preview', {
          revision: preview.revision, confirmed: true, modelRef: previewModel, sourceText: source, sourceLang, targetLang,
        }, AbortSignal.any([controller.signal, timeout]))
        if (controller.signal.aborted || previewRef.current !== stamp) return
        setPreviewResult({ stamp, text }); setPreviewPhase('ready')
      } catch (error) {
        if (controller.signal.aborted || previewRef.current !== stamp) return
        setPreviewError(errorText(error)); setPreviewConsent(null); setPreviewPhase('paused'); setPreviewReload(value => value + 1)
      }
    }, 650)
    return () => { clearTimeout(timer); controller.abort() }
  }, [interactive, previewEnabled, previewAvailable, previewSourceOK, previewStamp, composing, inProgress, loaded])

  function suspendPreview() {
    previewRef.current = null
    setPreviewConsent(null); setPreviewResult(null); setPreviewPhase('paused')
  }

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; rewriteRequest.current?.abort() }
  }, [])

  useEffect(() => {
    if (!dirty && !manual && !(source.trim() && (!session || differs))) return
    const before = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [dirty, manual, source, session, differs])

  useLayoutEffect(() => {
    rewriteRequest.current?.abort(); rewriteRequest.current = null
    setRewriteBusy(false); setRewrite(null); setRange(null); selectionIdentity.current = null
  }, [editIdentity])

  function selectRange(event) {
    const { selectionStart: start, selectionEnd: end } = event.currentTarget
    const next = end > start && edit.slice(start, end).trim() ? { start, end } : null
    if (selectionIdentity.current?.start === next?.start && selectionIdentity.current?.end === next?.end) return
    selectionIdentity.current = next
    setRange(next); setRewrite(null); cancelRewrite()
  }

  function cancelRewrite() {
    rewriteRequest.current?.abort(); rewriteRequest.current = null
    setRewriteBusy(false)
  }

  async function propose(mode) {
    if (!range || !detail || !session?.docId || rewriteRequest.current || differs) return
    const { start, end } = range
    if (end - start > (mode === 'word' ? 256 : 2048) || /[\r\n]/.test(edit.slice(start, end))) {
      setError('请选择单行内的词、短语或句子。'); return
    }
    const before = edit, stamp = editIdentity
    const ref = new AbortController()
    rewriteRequest.current = ref
    setRewriteBusy(true); setRewrite(null); setError('')
    try {
      const replacement = await generate('candidate', {
        mode, docId: session.docId, unitId, targetLang,
        baseRevisionId: detail.draft?.id ?? detail.accepted?.id ?? null,
        draftText: before, start, end,
        ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
      }, ref.signal)
      if (alive.current && !ref.signal.aborted && formalRef.current === stamp && rewriteRequest.current === ref)
        setRewrite({ before, replacement, start, end, stamp })
    } catch (error) {
      if (alive.current && !ref.signal.aborted && formalRef.current === stamp && rewriteRequest.current === ref)
        setError(errorText(error))
    } finally {
      if (rewriteRequest.current === ref) {
        rewriteRequest.current = null
        if (alive.current) setRewriteBusy(false)
      }
    }
  }

  function applyRewrite(result) {
    if (result.stamp !== formalRef.current || result.before !== edit) return setRewrite(null)
    setUndo(edit); setEdit(edit.slice(0, result.start) + result.replacement + edit.slice(result.end))
    setRewrite(null)
  }

  function remember(next) {
    if (dataDomainRef) {
      try {
        const key = 'ivoraige.u01.' + dataDomainRef
        if (next) sessionStorage.setItem(key, JSON.stringify(next)); else sessionStorage.removeItem(key)
      } catch {}
    }
    if (alive.current) setSession(next)
  }

  function baseline(source, sourceLang, targetLang) {
    original.current = { source, sourceLang, targetLang }
  }

  async function hydrate(value, preferred = '', { restore = false, valid = () => alive.current } = {}) {
    const docId = value.docId
    const [record, list] = await Promise.all([
      api('/documents/' + enc(docId)).then(x => x.document),
      allPages('/documents/' + enc(docId) + '/units', { targetLang: value.targetLang }),
    ])
    if (!valid()) return
    setDocument(record)
    setUnits(list)
    setUnitId(list.some(item => item.id === preferred) ? preferred : (list.find(item => item.translatable)?.id ?? ''))
    if (restore) {
      const restored = list.map(item => item.sourceText).join('\n\n')
      baseline(restored, value.sourceLang, value.targetLang)
      setSource(restored)
    }
  }

  useEffect(() => {
    if (!saved?.docId || loaded) return
    let valid = true
    hydrate(saved, '', { restore: true, valid: () => valid }).then(() => {
      if (valid) setLoaded(true)
    }).catch(error => {
      if (valid) { setError(errorText(error)); setLoaded(true) }
    })
    return () => { valid = false }
  }, [saved, loaded])

  useEffect(() => {
    if (!taskId) return
    let stopped = false, timer
    async function read() {
      try {
        const { task: latest } = await api('/tasks/' + enc(taskId))
        if (stopped) return
        setPollError('')
        setTask(latest)
        if (latest.state === 'queued' || latest.state === 'running') {
          timer = setTimeout(read, 450)
          return
        }
        if (latest.state === 'paused') return
        if (latest.state === 'succeeded') {
          const docId = session.docId || latest.result?.document?.id
          if (!docId) throw new Error('任务完成但没有返回可打开的文档。')
          const next = { ...session, docId, taskId: '' }
          await hydrate(next, session.unitId, { restore: !original.current, valid: () => !stopped })
          if (stopped) return
          remember(next)
          setRetry(value => value + 1)
        }
      } catch (error) {
        if (!stopped) setPollError(errorText(error))
      }
    }
    void read()
    return () => { stopped = true; clearTimeout(timer) }
  }, [taskId, retry])

  useEffect(() => {
    setDetail(null)
    setEdit('')
    setHistory([])
    setUndo(null)
    setCandidateId('')
    if (!session?.docId || !unitId) return
    let valid = true
    const target = session.targetLang
    Promise.all([detailFor(session.docId, unitId, target),
      allPages('/units/' + enc(unitId) + '/revisions', { targetLang: target })]).then(([next, list]) => {
      if (!valid) return
      setDetail(next)
      setEdit(visibleText(next, list))
      setHistory(list)
    }).catch(error => { if (valid) setError(errorText(error)) })
    return () => { valid = false }
  }, [session?.docId, session?.targetLang, unitId, retry])

  function guardChange(apply) {
    if (inProgress || !loaded || !languageReady) return
    // Never let an unresolved paragraph edit disappear on selection/input changes.
    if (dirty && !globalThis.confirm('当前译文尚未保存，放弃本次修改？')) return
    if (dirty) { setEdit(initial); setUndo(null) }
    setError('')
    apply()
  }

  function changeLanguages(nextSource, nextTarget) {
    if (manual && !globalThis.confirm('暂存译文尚未保存，变更语言后将放弃暂存译文。继续？')) return
    guardChange(() => {
      suspendPreview()
      setManual('')
      setSourceLang(nextSource)
      setTargetLang(nextTarget)
    })
  }

  function startFresh() {
    if (!dirty && (manual || (!session?.docId && source.trim()) || differs) && !globalThis.confirm('当前文本尚未保存，放弃后新建？')) return
    guardChange(() => {
      suspendPreview()
      original.current = null
      setSource(''); setManual(''); setUnitId(''); setUnits([]); setDocument(null)
      setPollError(''); setTask(null); remember(null); setLanguageReady(false)
    })
  }

  async function act(label, fn) {
    if (admitted.current) return
    admitted.current = true
    if (label === 'translate' && previewEnabled) suspendPreview()
    setError(''); setBusy(label)
    try { await fn() }
    catch (error) { if (alive.current) setError(errorText(error)) }
    finally {
      admitted.current = false
      if (alive.current) setBusy('')
    }
  }

  async function ensureDocument({ requireUnits = false } = {}) {
    if (session?.docId && !differs) return session
    const snapshot = { source, sourceLang, targetLang }
    const imported = await api('/documents/import', { method: 'POST', body: {
      contentBase64: encodeText(source), format: 'txt', language: sourceLang,
      title: source.trim().split(/\r\n|\n|\r/, 1)[0].slice(0, 72), origin: 'manual',
    }, timeout: 60000 })
    const docId = imported.document?.id
    if (!docId && imported.taskId) {
      // TXT may queue behind a busy owner; keep the admitted ID rather than re-importing.
      const next = { docId: '', taskId: imported.taskId, sourceLang, targetLang }
      baseline(snapshot.source, sourceLang, targetLang)
      remember(next)
      setTask(null)
      return null
    }
    if (!docId) throw new Error('没有取得文档或任务标识；请先从任务记录确认结果。')
    const next = { docId, taskId: '', sourceLang, targetLang }
    baseline(snapshot.source, sourceLang, targetLang)
    if (!alive.current) { remember(next); return null }
    setDocument(imported.document)
    remember(next)
    if (requireUnits) await hydrate(next)
    return next
  }

  function translate(scope = 'all') {
    return act('translate', async () => {
      const current = await ensureDocument()
      if (!current) return
      const { taskId } = await post('/documents/' + enc(current.docId) + '/translate', {
        targetLang: current.targetLang, mode: 'careful',
        ...(scope === 'unit' && unitId ? { unitIds: [unitId] } : {}),
        ...(permitsOverrides && runModel ? { modelRef: { connectionId: runModel.connectionId, model: runModel.model } } : {}),
      })
      if (!taskId) throw new Error('没有取得翻译任务标识，请先检查任务记录。')
      setTask(null); setPollError('')
      remember({ ...current, taskId, unitId })
    })
  }

  function writeDraft(current, lang, text) {
    return api('/units/' + enc(current.unit.id), { method: 'PATCH', body: {
      targetLang: lang, text, baseRevisionId: current.draft?.id ?? current.accepted?.id ?? null,
    } })
  }

  function saveSource() {
    return act('save', async () => {
      const next = await ensureDocument({ requireUnits: true })
      if (!next || !manual.trim()) return
      const parts = await allPages('/documents/' + enc(next.docId) + '/units', { targetLang: next.targetLang })
      const texts = parts.length === 1 ? [manual] : paragraphs(manual)
      if (texts.length !== parts.length) {
        setError('已保存原文。译文与原文段数不一致，未自动分配译文；可编辑下方暂存译文后重试，或逐段保存。')
        return
      }
      const rows = await Promise.all(parts.map(part => detailFor(next.docId, part.id, next.targetLang)))
      let written = 0
      try {
        for (const [i, row] of rows.entries()) {
          if (visibleText(row) !== texts[i]) {
            if (row.draft || row.accepted)
              throw new Error('第 ' + (i + 1) + ' 段已有译文，请在编辑区核对并修改，避免覆盖现有修订。')
            await writeDraft(row, next.targetLang, texts[i])
          }
          written++
        }
      } catch (cause) {
        throw new Error('已核对或保存 ' + written + ' 段；其余内容仍在暂存区。' + errorText(cause))
      } finally {
        setRetry(value => value + 1)
        setWholeTick(value => value + 1)
      }
      setManual('')
    })
  }

  function saveResult() {
    return act('save', async () => {
      await writeDraft(detail, session.targetLang, edit)
      setRetry(value => value + 1)
      setWholeTick(value => value + 1)
    })
  }

  function acceptDraft() {
    return act('accept', async () => {
      await post('/revisions/' + enc(draft.id) + '/accept', {
        expectedAcceptedRevisionId: detail.accepted?.id ?? null,
      })
      setRetry(value => value + 1)
      setWholeTick(value => value + 1)
    })
  }

  function taskAction(action) {
    return act(action, async () => {
      const { task: latest } = await post('/tasks/' + enc(taskId) + '/' + action, {})
      if (alive.current) { setTask(latest); setRetry(value => value + 1) }
    })
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); setCopied('已复制。') }
    catch { setCopied('无法访问剪贴板，请选中文本后复制。') }
  }

  const canImport = Boolean(has('importDocument') && capabilities?.inputFormats?.includes('txt') &&
    source.trim() && sourceLang !== targetLang && loaded && languageReady && !inProgress)
  const canTranslate = canImport && has('translate') && !(settings.value && !destination) && !invalidRun && !dirty
  function chooseService(key) {
    const next = runChoices.find(item => item.key === key)
    if (!next || key === modelChoice) return
    suspendPreview()
    setPreviewError('')
    setModelChoice(key)
    updateServicePreference?.({ last: modelReference(next) })
  }
  const canRewrite = has('ordinaryCandidate') && detail && range && !differs && !inProgress &&
    !(settings.value && !defaultModel)
  const wholeRows = !wholeData.loading && !wholeData.error && !differs && wholeData.value || []
  const wholeRowText = row => row.unit.id === unitId && detail ? edit : row.visibleText
  const wholeText = wholeRows.map(wholeRowText).filter(text => text.trim()).join('\n\n')
  const missingTranslation = wholeRows.some(row => !wholeRowText(row).trim())
  return <main className="ordinary-translation" aria-label="文本翻译">
    <div className="ordinary-translation-bar" aria-label="翻译语言与操作">
      <div className="ordinary-language-pair">
        <label><span>原文语言</span><Select disabled={inProgress || !loaded || !languageReady} value={sourceLang}
          onChange={event => changeLanguages(event.target.value, targetLang)}>
          {translationLanguages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </Select></label>
        <Button variant="secondary" disabled={inProgress || !loaded || !languageReady || sourceLang === targetLang} title="交换原文和目标语言，不交换文本" onClick={() => changeLanguages(targetLang, sourceLang)}>交换语言</Button>
        <label><span>目标语言</span><Select disabled={inProgress || !loaded || !languageReady} value={targetLang}
          onChange={event => changeLanguages(sourceLang, event.target.value)}>
          {translationLanguages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </Select></label>
      </div>
      <div className="ordinary-controls ordinary-submit">
        <Button disabled={!canTranslate} onClick={() => translate()}>翻译</Button>
        {running && task && task.state !== 'succeeded' && <Button variant="secondary" disabled={!!busy} onClick={() => taskAction('cancel')}>取消任务</Button>}
      </div>
    </div>
    <div className="ordinary-service" aria-label="翻译服务选项">
      <label><span>翻译服务</span><Select value={modelChoice ?? ''}
        disabled={!permitsOverrides || inProgress || settings.loading || Boolean(settings.error) || !runChoices.length}
        title={destination ? translationServiceLabel(settings.value, destination) : undefined}
        onChange={event => chooseService(event.target.value)}>
        <option value="" disabled>{canGetSettings ? settings.loading || servicePreferenceLoading ? '正在读取服务…' :
          permitsOverrides ? '请选择翻译服务' : translationServiceLabel(settings.value, defaultModel) || '由宿主管理'
          : '由宿主管理'}</option>
        {modelChoice && !runModel && <option value={modelChoice} disabled>所选服务已不可用</option>}
        {runChoices.map(item => <option key={item.key} value={item.key}>{translationServiceLabel(settings.value, item)}</option>)}
      </Select></label>
      {canGetSettings && !settings.loading && !settings.error && settings.value && !destination && !runChoices.length
        ? <p role="status" className="hint">请在<a data-ui="text-link" href="#/services">服务列表</a>加入服务。</p>
        : canGetSettings && <a data-ui="text-link" href="#/services">管理服务</a>}
      {canPreview && <a data-ui="text-link" href="#/settings/translation">预览设置</a>}
    </div>
    {canGetSettings && settings.error && <p role="status">无法读取翻译服务，请重新打开文本翻译后重试。</p>}
    {permitsOverrides && servicePreferenceError && <p role="status">无法读取或记住翻译服务偏好：{servicePreferenceError}</p>}
    {modelChoice && !runModel && !settings.loading && <p role="status">所选服务已不可用，请重新选择。</p>}
    {sourceLang === targetLang && <p role="status">请选择不同的原文语言和目标语言。</p>}
    {task && <div className="ordinary-task" role="status">{status(task.state)} <a data-ui="text-link" href={'#' + taskPath(task.id)}>查看原任务</a>
      {task.kind === 'translate' && ['failed', 'paused'].includes(task.state) &&
        <Button variant="secondary" disabled={inProgress} onClick={() => taskAction('resume')}>继续原任务</Button>}
      {task.error?.message && <span>{task.error.message}</span>}
      {task.state === 'canceled' && <span>已取消；已发送的请求不保证停止或免计费。</span>}
    </div>}
    {pollError && <ErrorBox message={pollError} onRetry={() => setRetry(value => value + 1)} />}
    {error && <ErrorBox message={error} />}
    {differs && <p role="status">输入或语言已变化。下次操作使用新的文本，不会覆盖已保存的原文和修订。</p>}
    <div className="ordinary-panels ordinary-editor">
      <section className="ordinary-pane">
        <div className="ordinary-pane-head"><label htmlFor="ordinary-source">原文</label></div>
        <textarea id="ordinary-source" data-ui="editor" disabled={inProgress || !loaded} value={source}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} onChange={event => {
          const value = event.target.value
          if (dirty) { guardChange(() => setSource(value)); return }
          setSource(value)
        }} placeholder="输入或粘贴原文" />
        <div className="ordinary-controls ordinary-pane-actions">
          {!session?.docId || differs ? <Button variant="secondary" disabled={!canImport} onClick={saveSource}>保存文本</Button> : null}
          {session && <Button variant="secondary" disabled={inProgress} onClick={startFresh}>新建文本</Button>}
        </div>
      </section>
      <section className="ordinary-pane">
        <div className="ordinary-pane-head">
          <label htmlFor="ordinary-result">译文{units.length > 1 && !differs ? '（当前段）' : ''}</label>
          {!differs && units.length > 1 && <label className="ordinary-segment"><span>段落</span><Select value={unitId} disabled={inProgress}
            onChange={event => guardChange(() => setUnitId(event.target.value))}>
            {units.map((item, i) => <option key={item.id} value={item.id}>{i + 1} · {item.sourceText.slice(0, 44)}</option>)}
          </Select></label>}
        </div>
        <textarea id="ordinary-result" data-ui="editor" disabled={inProgress || !loaded || Boolean(session?.docId && !differs && !detail)} value={output}
          onChange={event => session?.docId && !differs ? setEdit(event.target.value) : setManual(event.target.value)}
          placeholder="译文可直接修改" onSelect={selectRange} onPointerUp={selectRange} onKeyUp={selectRange} />
        <div className="ordinary-controls ordinary-pane-actions">
          <Button variant="secondary" disabled={!output} onClick={() => copy(output)}>复制译文</Button>
          {units.length > 1 && !differs &&
            <Button variant="secondary" onClick={() => setWhole(value => !value)}>{whole ? '隐藏全文' : '查看全文'}</Button>}
          {detail && !differs && <Button variant="secondary" disabled={!dirty || !edit.trim() || inProgress}
            onClick={saveResult}>保存译文草稿</Button>}
          {draft && !dirty && !differs && <Button variant="secondary" disabled={inProgress}
            onClick={acceptDraft}>接受此草稿</Button>}
          {unit && units.length > 1 && !differs && <Button variant="secondary" disabled={!canTranslate} onClick={() => translate('unit')}>翻译本段</Button>}
          {undo !== null && <Button variant="secondary" disabled={inProgress} onClick={() => { setEdit(undo); setUndo(null); setCandidateId('') }}>撤回采纳</Button>}
        </div>
        {has('ordinaryCandidate') && detail && !differs && <div className="ordinary-selection">
          <p className="hint">选中译文中的词或句子后请求替换。只替换单行选区，用默认正式翻译模型发送本段原文、选区及其邻近译文和可选要求。</p>
          {range && <label>修改要求（可选）<input value={instruction} maxLength={500}
            onChange={event => { cancelRewrite(); setRewrite(null); setInstruction(event.target.value) }} /></label>}
          <div className="ordinary-controls">
            <Button variant="secondary" disabled={!canRewrite || rewriteBusy} onClick={() => propose('word')}>替换选词</Button>
            <Button variant="secondary" disabled={!canRewrite || rewriteBusy} onClick={() => propose('sentence')}>重写选句</Button>
            {rewriteBusy && <Button variant="secondary" onClick={cancelRewrite}>取消改写</Button>}
          </div>
        </div>}
      </section>
    </div>
    {previewSettingsTarget?.isConnected && createPortal(
      <section className="ordinary-preview-controls" aria-label="当前文本即时预览">
        <SettingRow label="即时预览" note={previewConfig.loading && previewModel ? '读取服务…' :
          preview?.unavailableReason || (preview?.destination
            ? <>输入停顿时向 {preview.model}（{preview.destination}）发送原文和语言方向，可能计费。</>
            : '请先在文本翻译页选择可用的服务。')}>
          <SettingSwitch checked={previewEnabled}
            disabled={!previewEnabled && (!languageReady || !previewAvailable || inProgress || sourceLang === targetLang)}
            onChange={enabled => {
              if (enabled) {
                setPreviewConsent(previewPolicy); setPreviewError(''); setPreviewPhase('idle')
              } else suspendPreview()
            }} />
        </SettingRow>
        {previewConfig.error && <ErrorBox message={previewConfig.error} />}
      </section>, previewSettingsTarget)}
    {interactive && (previewEnabled || previewError) && <section className="ordinary-preview" aria-label="即时预览结果">
      {previewError && <ErrorBox message={previewError} />}
      {previewEnabled && <p className="hint" role="status">{composing ? '等待输入完成。' : !previewSourceOK
        ? source.length > 16000 ? '原文超过预览上限（16,000 字符）。' : '输入原文后才发送预览。' :
        previewPhase === 'loading' ? '正在获取预览…' : previewPhase === 'scheduled' ? '等待输入停顿…' : '即时预览已启用。'}</p>}
        {previewResult?.stamp === previewStamp && previewEnabled && !composing && <section className="ordinary-candidate">
          <p>预览候选，不会自动写入译文。</p><pre>{previewResult.text}</pre>
          <Button variant="secondary" onClick={() => {
            if (previewRef.current !== previewResult.stamp) return
            if (!session?.docId || differs || units.length !== 1 || !detail) setManual(previewResult.text)
            else { setUndo(edit); setEdit(previewResult.text) }
            suspendPreview()
          }}>采纳预览</Button>{' '}
          <Button variant="secondary" onClick={() => copy(previewResult.text)}>复制预览</Button>
        </section>}
      </section>}
    {copied && <p role="status">{copied}</p>}
    {whole && !differs && <section className="ordinary-history" aria-label="全文译文">
      <h2>全文译文</h2>
      {wholeData.loading && <p role="status">正在读取各段译文…</p>}
      {wholeData.error && <ErrorBox message={wholeData.error} onRetry={() => setWholeTick(value => value + 1)} />}
      {wholeRows.length > 0 && <ol>{wholeRows.map(row => <li key={row.unit.id}>
        <pre>{wholeRowText(row) || '（尚未保存译文）'}</pre>
        {row.draft && <p className="hint">{row.hasSavedDraft ? '已保存草稿，尚未接受。' : '有未采纳的候选。'}</p>}
        <Button variant="secondary" disabled={inProgress} onClick={() => guardChange(() => setUnitId(row.unit.id))}>编辑这一段</Button>
      </li>)}</ol>}
      <Button variant="secondary" disabled={!wholeText} onClick={() => copy(wholeText)}>
        {missingTranslation ? '复制已有各段' : '复制全文'}
      </Button>
      {missingTranslation && <p className="hint">未填写的段落不计入复制。</p>}
    </section>}
    {rewrite && rewrite.stamp === editIdentity && !differs && <section className="ordinary-candidate" aria-label="选区改写候选">
      <h2>选区改写候选</h2>
      <Change before={rewrite.before.slice(rewrite.start, rewrite.end)} after={rewrite.replacement} />
      <Button variant="secondary" disabled={inProgress} onClick={() => applyRewrite(rewrite)}>采纳选区候选</Button>
      {' '}<Button variant="secondary" onClick={() => setRewrite(null)}>拒绝选区候选</Button>
    </section>}
    {manual && session?.docId && !differs && <details>
      <summary>暂存译文（尚未保存）</summary>
      <label>暂存译文<textarea value={manual} disabled={inProgress} onChange={event => setManual(event.target.value)} /></label>
      <Button variant="secondary" disabled={inProgress || !manual.trim()} onClick={saveSource}>将暂存译文保存为草稿</Button>
      <Button variant="secondary" onClick={() => copy(manual)}>复制暂存译文</Button>
    </details>}
    {candidate && !differs && <section className="ordinary-candidate" aria-label="翻译候选">
      <h2>翻译候选</h2>
      <Change before={edit} after={candidate.text} />
      <Button disabled={inProgress} variant="secondary" onClick={() => {
        setUndo(edit); setEdit(candidate.text); setCandidateId(candidate.id)
      }}>采纳到编辑框</Button>
      {' '}<Button disabled={inProgress} variant="secondary" onClick={() => setCandidateId(candidate.id)}>暂不采纳</Button>
    </section>}
    {history.length > 0 && !differs && <details className="ordinary-history"><summary>本段修订记录</summary>
      <ol>{[...history].reverse().map(row => <li key={row.id}>
        <pre>{row.text}</pre>
        <Button variant="secondary" disabled={inProgress} onClick={() => { setUndo(edit); setEdit(row.text) }}>载入编辑框</Button>
      </li>)}</ol>
    </details>}
    {document && !differs && <footer className="ordinary-links">
      <a data-ui="text-link" href={'#' + documentPath(document.id)}>打开原文档和全部段落</a>
      {has('addProjectDocument') && <ProjectDocumentJoin sourceDocument={document}
        candidateVersion={projectCandidateVersion} disabled={inProgress || dirty} onJoined={setDocument} />}
    </footer>}
  </main>
}
