import React, { useEffect, useRef, useState } from 'react'
import { api, allPages, query } from './client.mjs'
import { ownerFetch } from './host-session.mjs'
import { documentPath, taskPath } from './navigation.mjs'
import { ProjectDocumentJoin } from './project-document-join.jsx'
import { resourcePolicy } from '../src/resource-policy.mjs'
import { isTranslationTimeout, MAX_TRANSLATION_TIMEOUT_MS } from '../src/request-timeout.mjs'
import { Button, ErrorBox, Select, status, useRemote } from './ui.jsx'
import './ordinary-translation.css'

const active = new Set(['queued', 'running', 'paused'])
const languages = [['en', '英语'], ['zh-CN', '简体中文'], ['zh-TW', '繁体中文'], ['ja', '日语'], ['ko', '韩语'], ['fr', '法语'], ['de', '德语'], ['es', '西班牙语']]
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

function visibleEndpoint(target) {
  try { const url = new URL(target); return url.origin + url.pathname } catch { return '' }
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

export function OrdinaryTranslation({ capabilities, dataDomainRef, settingsVersion, projectCandidateVersion }) {
  const [saved] = useState(() => readSession(dataDomainRef))
  const [session, setSession] = useState(saved)
  const [source, setSource] = useState('')
  const [sourceLang, setSourceLang] = useState(saved?.sourceLang ?? 'en')
  const [targetLang, setTargetLang] = useState(saved?.targetLang ?? 'zh-CN')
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
  const [modelChoice, setModelChoice] = useState('')
  const [timeoutChoice, setTimeoutChoice] = useState('')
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
  const [previewAsk, setPreviewAsk] = useState(null)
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
  const settings = useRemote(() => canGetSettings ?
    api('/settings/modelconfig').then(value => value.settings) : Promise.resolve(null), [canGetSettings, settingsVersion])
  const canPreview = has('getOrdinaryPreview') && has('ordinaryPreview')
  const previewConfig = useRemote(() => canPreview ? api('/ordinary/preview').then(value => value.preview) :
    Promise.resolve(null), [canPreview, settingsVersion, previewReload])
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
  const runChoices = permitsOverrides ? (settings.value?.savedModels ?? []).flatMap(item => {
    const connectionId = item.connectionId ?? item.provider
    if (!settings.value.routes?.[connectionId]) return []
    return [{ ...item, connectionId, key: JSON.stringify([connectionId, item.model]) }]
  }) : []
  const runModel = runChoices.find(item => item.key === modelChoice)
  const defaultModel = settings.value?.selected
  const destination = permitsOverrides && modelChoice ? runModel : defaultModel
  const inheritedTimeout = runModel?.inheritTimeout ? settings.value?.runtimeTimeout?.timeoutMs :
    destination?.timeoutMs ?? settings.value?.runtimeTimeout?.timeoutMs
  const runTimeout = permitsOverrides && timeoutChoice ? Number(timeoutChoice) : undefined
  const invalidRun = permitsOverrides && (settings.loading || settings.error || (modelChoice && !runModel) ||
    (runTimeout !== undefined && !isTranslationTimeout(runTimeout)))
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

  const preview = previewConfig.value
  const previewPolicy = preview && !previewConfig.error && !preview.unavailableReason && preview.destination
    ? JSON.stringify([preview.revision, preview.connectionId, preview.model, preview.destination,
      session?.docId ?? '', sourceLang, targetLang]) : null
  const previewStamp = JSON.stringify([previewPolicy, source])
  previewRef.current = previewStamp
  const previewEnabled = Boolean(previewPolicy && previewConsent === previewPolicy)
  const previewAvailable = canPreview && !previewConfig.loading && Boolean(previewPolicy)
  const previewSourceOK = sourceLang !== targetLang && source.trim() && source.length <= 16000

  useEffect(() => {
    if (previewAsk && previewAsk !== previewPolicy) setPreviewAsk(null)
    if (!previewConsent || previewEnabled) return
    setPreviewConsent(null); setPreviewAsk(null); setPreviewResult(null); setPreviewPhase('paused')
  }, [previewConsent, previewEnabled, previewAsk, previewPolicy])

  useEffect(() => {
    setPreviewResult(null)
    if (!previewEnabled || !previewAvailable || !previewSourceOK || composing || inProgress || !loaded) return
    const controller = new AbortController()
    const stamp = previewStamp
    setPreviewPhase('scheduled')
    const timer = setTimeout(async () => {
      if (controller.signal.aborted || previewRef.current !== stamp) return
      setPreviewPhase('loading')
      try {
        const timeout = AbortSignal.timeout(60000)
        const text = await generate('preview', {
          revision: preview.revision, confirmed: true, sourceText: source, sourceLang, targetLang,
        }, AbortSignal.any([controller.signal, timeout]))
        if (controller.signal.aborted || previewRef.current !== stamp) return
        setPreviewResult({ stamp, text }); setPreviewPhase('ready')
      } catch (error) {
        if (controller.signal.aborted || previewRef.current !== stamp) return
        setPreviewError(errorText(error)); setPreviewConsent(null); setPreviewPhase('paused'); setPreviewReload(value => value + 1)
      }
    }, 650)
    return () => { clearTimeout(timer); controller.abort() }
  }, [previewEnabled, previewAvailable, previewSourceOK, previewStamp, composing, inProgress, loaded])

  function suspendPreview() {
    previewRef.current = null
    setPreviewConsent(null); setPreviewAsk(null); setPreviewResult(null); setPreviewPhase('paused')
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

  useEffect(() => {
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
    if (inProgress || !loaded) return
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
      original.current = null
      setSource(''); setManual(''); setUnitId(''); setUnits([]); setDocument(null)
      setPollError(''); setTask(null); remember(null)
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
        ...(runTimeout !== undefined ? { timeoutMs: runTimeout } : {}),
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
    source.trim() && sourceLang !== targetLang && loaded && !inProgress)
  const canTranslate = canImport && has('translate') && !(settings.value && !destination) && !invalidRun && !dirty
  const hasDestination = Boolean(destination)
  const modelName = destination?.model ?? ''
  const connectionId = destination?.connectionId ?? destination?.provider
  const endpoint = visibleEndpoint(destination?.baseURL ?? settings.value?.routes?.[connectionId]?.baseURL)
  const canRewrite = has('ordinaryCandidate') && detail && range && !differs && !inProgress &&
    !(settings.value && !defaultModel)
  const wholeRows = !wholeData.loading && !wholeData.error && !differs && wholeData.value || []
  const wholeRowText = row => row.unit.id === unitId && detail ? edit : row.visibleText
  const wholeText = wholeRows.map(wholeRowText).filter(text => text.trim()).join('\n\n')
  const missingTranslation = wholeRows.some(row => !wholeRowText(row).trim())
  return <main className="ordinary-translation" aria-label="文本翻译">
    <div className="ordinary-translation-bar" aria-label="翻译语言与操作">
      <div className="ordinary-language-pair">
        <label><span>原文语言</span><Select disabled={inProgress || !loaded} value={sourceLang}
          onChange={event => changeLanguages(event.target.value, targetLang)}>
          {languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </Select></label>
        <Button variant="secondary" disabled={inProgress || !loaded || sourceLang === targetLang} title="交换原文和目标语言，不交换文本" onClick={() => changeLanguages(targetLang, sourceLang)}>交换语言</Button>
        <label><span>目标语言</span><Select disabled={inProgress || !loaded} value={targetLang}
          onChange={event => changeLanguages(sourceLang, event.target.value)}>
          {languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </Select></label>
      </div>
      <div className="ordinary-controls ordinary-submit">
        <Button disabled={!canTranslate} onClick={() => translate()}>翻译</Button>
        {running && task && task.state !== 'succeeded' && <Button variant="secondary" disabled={!!busy} onClick={() => taskAction('cancel')}>取消任务</Button>}
      </div>
    </div>
    {settings.value && !destination && <p role="status" className="hint ordinary-model-warning">
      未选定正式模型，可继续编辑和保存文本。
      {has('getSettings') && <> <a data-ui="text-link" href="#/services">选择模型</a></>}
    </p>}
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
    <div className="ordinary-tools">
      <details className="ordinary-model">
        <summary>翻译服务{modelName ? ' · ' + modelName : ''}</summary>
        <p className="hint">{hasDestination ? <>正式翻译使用 {modelName}。点击「翻译」会将原文发送到已配置的模型服务；费用视服务而定。</> :
      settings.value ? '还没有选定正式模型，仍可编辑和保存。' : '正式翻译使用宿主提供的模型；没有可用模型时，任务会明确报错。'}
      {has('getSettings') && <> <a data-ui="text-link" href="#/services">打开服务</a></>}</p>
        {permitsOverrides && settings.value && <div className="ordinary-controls" aria-label="本次正式翻译设置">
          <label>本次正式翻译模型 <Select value={modelChoice} disabled={inProgress || settings.loading}
            onChange={event => setModelChoice(event.target.value)}>
            <option value="">沿用默认{defaultModel?.model ? ' · ' + defaultModel.model : ''}</option>
            {modelChoice && !runModel && <option value={modelChoice}>原先选择的模型已不可用</option>}
            {runChoices.map(item => <option key={item.key} value={item.key}>{item.model} · {item.connectionId}</option>)}
          </Select></label>
          <label>本次请求超时 (ms) <input data-ui="input" type="number" min="1" max={MAX_TRANSLATION_TIMEOUT_MS}
            value={timeoutChoice} placeholder={inheritedTimeout ? String(inheritedTimeout) : '沿用默认'}
            disabled={inProgress || settings.loading} onChange={event => setTimeoutChoice(event.target.value)} /></label>
          {(modelChoice || timeoutChoice) && <Button variant="secondary" disabled={inProgress}
            onClick={() => { setModelChoice(''); setTimeoutChoice('') }}>恢复默认</Button>}
        </div>}
        {permitsOverrides && settings.error && <p role="status">无法读取本次翻译所需的模型设置，请重新打开文本翻译后重试。</p>}
        {permitsOverrides && modelChoice && !runModel && <p role="status">所选模型已不可用，请重选或恢复默认。</p>}
        {runTimeout !== undefined && !isTranslationTimeout(runTimeout) && <p role="status">请填写有效的正整数毫秒，或留空继承。</p>}
        {modelName && <dl><dt>模型</dt><dd>{modelName}（{runModel ? '本次覆盖' : '默认'}）</dd><dt>连接</dt><dd>{connectionId ?? '由宿主管理'}</dd>
        <dt>端点</dt><dd>{endpoint || '由提供商路由决定'}</dd>
        <dt>超时</dt><dd>{runTimeout && isTranslationTimeout(runTimeout) ? runTimeout + ' ms（本次覆盖）' :
          inheritedTimeout ? inheritedTimeout + ' ms（继承）' : '继承当前运行设置'}</dd>
        <dt>应用方式</dt><dd>生成结果先进入候选；保存草稿与接受用于输出分别操作。</dd></dl>}
      </details>
      <section className="ordinary-preview" aria-label="即时预览">
        <h2>即时预览</h2>
        <p className="hint ordinary-preview-route">{preview ? <>{preview.model} · {preview.destination || '目的地未确认'}</> :
          canPreview ? '没有可用的预览默认模型。' : '当前宿主没有提供即时预览。'}
          {' '}{has('getSettings') && has('updatePreviewSettings') && capabilities?.settingsPages?.some(page => page.id === 'models') &&
            <a data-ui="text-link" href="#/settings/models?tab=preview">预览模型设置</a>}</p>
        {preview?.unavailableReason && <p role="status">{preview.unavailableReason}</p>}
        {previewConfig.error && <ErrorBox message={previewConfig.error} onRetry={() => setPreviewReload(v => v + 1)} />}
        {previewError && <ErrorBox message={previewError} />}
        {previewAvailable && !previewEnabled && !previewAsk &&
          <Button variant="secondary" disabled={inProgress || sourceLang === targetLang}
            onClick={() => { setPreviewError(''); setPreviewAsk(previewPolicy) }}>
            {previewPhase === 'paused' ? '重新启用预览' : '启用即时预览'}
          </Button>}
        {previewAsk === previewPolicy && previewAvailable && !previewEnabled && <div className="ordinary-candidate" role="group" aria-label="确认即时预览">
          <p>输入停顿后会自动发送原文框内的全部文本及当前语言方向，不发送项目、译文、术语或历史。
            目的地：{preview.destination}。宿主直连、不会跟随重定向或使用环境代理；服务内部仍可能转发。最多请求 2,048 个输出 token，可能计费，具体费用未知。</p>
          <Button disabled={inProgress || !previewAvailable} onClick={() => {
            setPreviewConsent(previewPolicy); setPreviewAsk(null); setPreviewError(''); setPreviewPhase('idle')
          }}>确认开启并自动发送</Button>{' '}
          <Button variant="secondary" onClick={() => setPreviewAsk(null)}>不开启</Button>
        </div>}
        {previewEnabled && <>
          <Button variant="secondary" onClick={suspendPreview}>暂停即时预览</Button>
          <p className="hint" role="status">{composing ? '等待输入完成。' : !previewSourceOK
            ? source.length > 16000 ? '原文超过预览上限（16,000 字符）。' : '输入原文后才发送预览。' :
            previewPhase === 'loading' ? '正在获取预览…' : previewPhase === 'scheduled' ? '等待输入停顿…' : '预览已启用。'}
            {' '}已发请求不保证停止或免计费。</p>
        </>}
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
      </section>
    </div>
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
