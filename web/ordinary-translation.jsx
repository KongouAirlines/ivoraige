import { useLocale } from './interface-locale.jsx'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, allPages, query } from './client.mjs'
import { ownerFetch } from './host-session.mjs'
import { projectDocumentPath, taskPath } from './navigation.mjs'
import { ProjectDocumentJoin } from './project-document-join.jsx'
import { setupSamples } from '../src/setup-samples.mjs'
import { ordinaryTaskId } from '../src/ordinary-request.mjs'
import { resourcePolicy } from '../src/resource-policy.mjs'
import { defaultTranslationLanguages, translationLanguages } from '../src/translation-languages.mjs'
import { Button, ErrorBox, Select, status, useRemote, useSavingGuard } from './ui.jsx'
import { PreviewSwitch, previewPolicyKey } from './translation-preview-settings.jsx'
import { translationPreviewSettingsPath } from './settings-navigation.mjs'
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


async function directResult(docId, id) {
  let coverage
  const rows = await allPages('/documents/' + enc(docId) + '/direct-translations/' + enc(id) + '/units',
    {}, page => { coverage ??= page.coverage })
  return { id, coverage, text: rows.map(row => row.readableText ?? row.text).join('\n\n'),
    echo: coverage?.translated > 0 && rows.every(row =>
      (row.readableText ?? row.text)?.trim() === (row.sourceText ?? row.unit?.sourceText)?.trim()) }
}

function readSession(domain) {
  if (!domain) return null
  try {
    const data = JSON.parse(sessionStorage.getItem('ivoraige.u01.' + domain))
    return data && typeof data.docId === 'string' && typeof data.sourceLang === 'string' &&
      typeof data.targetLang === 'string' && (!data.taskId || typeof data.taskId === 'string') &&
      (!data.directTaskId || typeof data.directTaskId === 'string') ? data : null
  } catch { return null }
}

async function detailFor(docId, unitId, targetLang) {
  return api('/units/' + enc(unitId) + query({ targetLang, docId }))
}

function encodeText(text) {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length > resourcePolicy.uploadFileBytes) throw new Error('The source exceeds the text import limit.')
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x4000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000))
  return btoa(binary)
}

function Change({ before, after }) {
  const { t } = useLocale()
  const a = Array.from(before), b = Array.from(after)
  let start = 0, end = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start &&
    a[a.length - end - 1] === b[b.length - end - 1]) end++
  const middle = chars => chars.slice(start, chars.length - end).join('')
  return <div className="ordinary-panels ordinary-diff">
    <div><strong>{t('Before')}</strong><pre>{a.slice(0, start).join('')}<del>{middle(a)}</del>{a.slice(a.length - end).join('')}</pre></div>
    <div><strong>{t('After')}</strong><pre>{b.slice(0, start).join('')}<ins>{middle(b)}</ins>{b.slice(b.length - end).join('')}</pre></div>
  </div>
}

async function generate(path, body, signal) {
  const response = await ownerFetch('/api/ordinary/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', signal,
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error?.message ?? 'Could not obtain a translation suggestion.')
  if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('The model returned no usable suggestion.')
  return data.text
}

function errorText(error) {
  return error?.message ?? String(error)
}

export function OrdinaryTranslation({ trySample, capabilities, dataDomainRef, settingsVersion, projectCandidateVersion,
  settings, servicePreference, servicePreferenceLoading, servicePreferenceError,
  updateServicePreference, previewSettingsTarget, interactive = true, entryPreviewGrant, revokeEntryPreview, onWorkspaceDirtyChange }) {
  const { t, languageName, number } = useLocale()
  const [saved] = useState(() => readSession(dataDomainRef))
  const [entryGrant, setEntryGrant] = useState(() => entryPreviewGrant)
  const [entryPreviewPaused, setEntryPreviewPaused] = useState(false)
  // Only a new, empty editor may receive a sample. Restoring a draft has
  // priority and preview consent for free typing never covers a sample.
  const resumeExample = saved?.example === true && !saved.docId && !!saved.requestId &&
    Object.hasOwn(setupSamples, saved.sourceLang)
  const [sample, setSample] = useState(() => resumeExample || (!saved && !!trySample))
  const [freshText, setFreshText] = useState(!saved && !sample)
  const [session, setSession] = useState(saved)
  const [source, setSource] = useState(() => resumeExample ? setupSamples[saved.sourceLang] : '')
  const [sourceLang, setSourceLang] = useState(saved?.sourceLang ?? defaultTranslationLanguages.source)
  const [targetLang, setTargetLang] = useState(saved?.targetLang ?? defaultTranslationLanguages.target)
  const [languageReady, setLanguageReady] = useState(Boolean(saved))
  useEffect(() => {
    if (languageReady || servicePreferenceLoading) return
    // Only seed a new editor; changes made in Settings do not alter this text.
    const pair = servicePreference?.languages ?? defaultTranslationLanguages
    setSourceLang(pair.source)
    setTargetLang(pair.target)
    if (sample) setSource(text => text || setupSamples[pair.source] || setupSamples.en)
    setLanguageReady(true)
  }, [languageReady, servicePreferenceLoading, servicePreference, sample])
  const [task, setTask] = useState(null)
  const [document, setDocument] = useState(null)
  const [units, setUnits] = useState([])
  const [unitId, setUnitId] = useState('')
  const [detail, setDetail] = useState(null)
  const [history, setHistory] = useState([])
  const [edit, setEdit] = useState('')
  const [manual, setManual] = useState('')
  const [directEdit, setDirectEdit] = useState(null)
  const [undo, setUndo] = useState(null)
  const [copied, setCopied] = useState('')
  const [modelChoice, setModelChoice] = useState(null)
  const [busy, setBusy] = useState('')
  useSavingGuard(busy === 'save' || busy === 'accept')
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [missingRequest, setMissingRequest] = useState('')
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
  const canDirect = has('listDirectTranslationUnits')
  const differs = Boolean(original.current && (source !== original.current.source || sourceLang !== original.current.sourceLang || targetLang !== original.current.targetLang))
  const directId = session?.docId && session?.directTaskId ? session.directTaskId : ''
  // Direct capability determines new runs; only an actual direct result changes the editor.
  const direct = Boolean(directId && !differs)
  const directData = useRemote(() => canDirect && directId
    ? directResult(session.docId, directId)
    : Promise.resolve(null), [canDirect, directId, session?.docId, retry])
  const directText = directData.value?.id === directId ? directData.value.text : ''
  const taskId = session?.taskId
  const result = direct && !taskId && !directData.error && directData.value?.id === directId ? directData.value : null
  const failed = result?.coverage?.failed ?? 0
  const canRetryRequest = !!session?.requestId && !!taskId && missingRequest === taskId
  const pending = !!taskId && !canRetryRequest && (!task || active.has(task.state) || task.state === 'succeeded')
  const running = pending && task?.state !== 'paused'
  const inProgress = !!busy || running
  const unit = units.find(item => item.id === unitId)
  const draft = savedDraft(detail, history)
  const candidate = detail?.draft && detail.draft.origin !== 'human' && detail.draft.id !== candidateId ? detail.draft : null
  const initial = visibleText(detail, history)
  const dirty = direct ? directEdit !== null && directEdit !== directText : Boolean(detail && edit !== initial)
  const output = direct ? directEdit ?? (!differs ? directText : '') : session?.docId && !differs ? edit : manual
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
    if (!permitsOverrides || settings.loading || !settings.value || servicePreferenceLoading) return
    // Allow a service added from an unconfigured editor. A real choice,
    // including an unavailable reference, always remains latched.
    if (modelChoice !== null && (modelChoice || !defaultModel || servicePreference.mode === 'fixed' ||
        servicePreference.last || servicePreferenceError)) return
    if (servicePreferenceError) { setModelChoice(''); return }
    const preferred = servicePreference.mode === 'fixed' ? servicePreference.fixed : servicePreference.last ?? defaultModel
    setModelChoice(serviceKey(preferred))
  }, [permitsOverrides, modelChoice, settings.loading, settings.value, servicePreferenceLoading, servicePreferenceError, servicePreference, defaultModel])
  const editIdentity = JSON.stringify([session?.docId, unitId, source, sourceLang, targetLang, edit,
    detail?.draft?.id ?? detail?.accepted?.id ?? null, modelChoice, settingsVersion,
    settings.value?.revisions?.routes, settings.value?.revisions?.selected])
  formalRef.current = editIdentity
  const showWhole = !direct && whole && !differs
  const wholeData = useRemote(() => showWhole && units.length > 1 && session?.docId
    ? Promise.all(units.map(async item => {
      const row = await detailFor(session.docId, item.id, session.targetLang)
      const list = row.draft && row.draft.origin !== 'human' ?
        await allPages('/units/' + enc(item.id) + '/revisions', { targetLang: session.targetLang }) : []
      return { ...row, visibleText: visibleText(row, list), hasSavedDraft: Boolean(savedDraft(row, list)) }
    }))
    : Promise.resolve(null), [showWhole, session?.docId, session?.targetLang, units, wholeTick])

  const preview = previewConfig.value?.request === previewRequest ? previewConfig.value?.preview : null
  const basePolicy = previewPolicyKey(preview, previewModel, sourceLang, targetLang)
  const previewPolicy = basePolicy && JSON.stringify([basePolicy, session?.docId ?? ''])
  const entryGrantCurrent = freshText && !session && entryGrant && entryGrant.id === entryPreviewGrant?.id
  const entryGrantEnabled = Boolean(languageReady && entryGrantCurrent && entryGrant.policy === basePolicy)
  const previewStamp = JSON.stringify([previewPolicy, source])
  previewRef.current = interactive ? previewStamp : null
  const previewEnabled = Boolean(previewPolicy && (previewConsent === previewPolicy || (entryGrantEnabled && !entryPreviewPaused)))
  // A translated or restored document cannot inherit a grant for new text,
  // but Settings must still show and allow revoking that live host grant.
  const previewAuthorized = previewEnabled || Boolean(entryPreviewGrant)
  const previewAvailable = canPreview && !previewConfig.loading && !previewConfig.error && Boolean(previewPolicy)
  const previewSourceOK = sourceLang !== targetLang && source.trim() && source.length <= 16000

  useEffect(() => {
    if (!previewConsent || previewConsent === previewPolicy) return
    setPreviewConsent(null); setPreviewResult(null); setPreviewPhase('paused')
  }, [previewConsent, previewPolicy])

  useEffect(() => {
    if (!entryGrantCurrent || !languageReady || servicePreferenceLoading || (permitsOverrides && modelChoice === null) ||
        settings.loading || settings.error ||
        previewConfig.loading || previewConfig.error || (previewRequest && previewConfig.value?.request !== previewRequest)) return
    if (entryGrant.policy !== basePolicy) revokeEntryPreview?.(entryGrant)
  }, [entryGrantCurrent, entryGrant, basePolicy, languageReady, servicePreferenceLoading, permitsOverrides, modelChoice,
    settings.loading, settings.error, previewConfig.loading, previewConfig.error, previewConfig.value, previewRequest, revokeEntryPreview])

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
        setPreviewError(errorText(error)); pausePreview(); setPreviewReload(value => value + 1)
      }
    }, 650)
    return () => { clearTimeout(timer); controller.abort() }
  }, [interactive, previewEnabled, previewAvailable, previewSourceOK, previewStamp, composing, inProgress, loaded])

  function pausePreview() {
    // Consuming a suggestion or running a translation ends preview for this
    // text; it does not withdraw permission for a later matching new text.
    setEntryPreviewPaused(true)
    previewRef.current = null
    setPreviewConsent(null); setPreviewResult(null); setPreviewPhase('paused')
  }

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; rewriteRequest.current?.abort() }
  }, [])

  const untouchedSample = sample && !session?.docId && source === setupSamples[sourceLang]
  const hasUnsavedText = Boolean(dirty || manual || (!untouchedSample && source.trim() && (!session?.docId || differs)))
  useLayoutEffect(() => {
    onWorkspaceDirtyChange?.(hasUnsavedText)
    return () => onWorkspaceDirtyChange?.(false)
  }, [hasUnsavedText, onWorkspaceDirtyChange])

  useEffect(() => {
    if (!hasUnsavedText) return
    const before = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [hasUnsavedText])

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
    if (!canRewrite || !session?.docId || rewriteRequest.current) return
    const { start, end } = range
    if (end - start > (mode === 'word' ? 256 : 2048) || /[\r\n]/.test(edit.slice(start, end))) {
      setError('Select a word, phrase or sentence on a single line.'); return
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
        ...(permitsOverrides && runModel ? { modelRef: modelReference(runModel) } : {}),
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

  function cacheSession(next) {
    if (dataDomainRef) {
      try {
        const key = 'ivoraige.u01.' + dataDomainRef
        if (next) sessionStorage.setItem(key, JSON.stringify(next)); else sessionStorage.removeItem(key)
      } catch {}
    }
  }

  function remember(next) {
    cacheSession(next)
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
        setPollError(''); setMissingRequest('')
        setTask(latest)
        if (latest.state === 'queued' || latest.state === 'running') {
          timer = setTimeout(read, 450)
          return
        }
        if (latest.state === 'paused') return
        if (latest.state === 'succeeded') {
          const docId = session.docId || latest.docId || latest.result?.document?.id
          if (!docId) throw new Error('The task finished without a document to open.')
          const next = { ...session, docId, taskId: '', requestId: undefined,
            ...(latest.mode === 'direct' ? { directTaskId: latest.id } : {}) }
          if (latest.mode === 'direct') { setDirectEdit(null); setManual('') }
          await hydrate(next, session.unitId, { restore: !original.current || !session.docId, valid: () => !stopped })
          if (stopped) return
          remember(next)
          setRetry(value => value + 1)
        }
      } catch (error) {
        if (stopped) return
        if (session.requestId && error.code === 'NOT_FOUND') {
          setMissingRequest(taskId)
          setPollError(!session.docId && !source.trim()
            ? t('No matching import yet. Check again or re-enter your source text.')
            : t('No matching task yet. Check again or confirm before resubmitting.'))
        } else setPollError(errorText(error))
      }
    }
    void read()
    return () => { stopped = true; clearTimeout(timer) }
  }, [taskId, session?.requestId, retry])

  useEffect(() => {
    setDetail(null)
    setEdit('')
    setHistory([])
    setUndo(null)
    setCandidateId('')
    if (direct || !session?.docId || !unitId) return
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
  }, [direct, session?.docId, session?.targetLang, unitId, retry])

  function guardChange(apply) {
    if (inProgress || !loaded || !languageReady) return
    // Never let an unresolved paragraph edit disappear on selection/input changes.
    if (dirty && !globalThis.confirm(t('Discard the unsaved translation edits?'))) return
    if (dirty) { setEdit(initial); setDirectEdit(null); setUndo(null) }
    setError('')
    apply()
  }

  function changeLanguages(nextSource, nextTarget) {
    if (manual && !globalThis.confirm(t('Changing the languages will discard the unsaved translation. Continue?'))) return
    guardChange(() => {
      pausePreview()
      setManual('')
      setSourceLang(nextSource)
      setTargetLang(nextTarget)
    })
  }

  function startFresh() {
    if (!dirty && (manual || (!session?.docId && source.trim()) || differs) && !globalThis.confirm(t('Discard the unsaved text and start a new one?'))) return
    guardChange(() => {
      pausePreview()
      setSample(false)
      setFreshText(true); setEntryGrant(entryPreviewGrant); setEntryPreviewPaused(false)
      original.current = null
      setSource(''); setManual(''); setDirectEdit(null); setUnitId(''); setUnits([]); setDocument(null)
      setPollError(''); setTask(null); remember(null); setLanguageReady(false)
    })
  }

  async function act(label, fn) {
    if (admitted.current) return
    admitted.current = true
    if (label === 'translate' && previewEnabled) pausePreview()
    setError(''); setBusy(label)
    try { await fn() }
    catch (error) { if (alive.current) setError(errorText(error)) }
    finally {
      admitted.current = false
      if (alive.current) setBusy('')
    }
  }

  // Keep only the reference and language pair. On an ambiguous POST never
  // replay a write automatically, even after a page reload or owner restart.
  async function createTextTask(path, body, previous, timeout) {
    if (!capabilities?.features?.includes('ordinary-text-requests') || (previous && body.mode !== 'direct'))
      return api(path, { method: 'POST', body, timeout })
    const requestId = canRetryRequest && previous?.docId === (session.docId || undefined)
      ? session.requestId : crypto.randomUUID()
    const receipt = { ...(previous ?? { docId: '', sourceLang, targetLang,
      ...(untouchedSample ? { example: true } : {}) }),
      taskId: ordinaryTaskId(requestId, previous?.docId), requestId }
    cacheSession(receipt)
    try {
      const result = await api(path, { method: 'POST', body: { ...body, requestId }, timeout })
      if (result.taskId !== receipt.taskId) throw new Error('Missing task receipt')
      return result
    } catch (error) {
      if (typeof error.code === 'string' && error.details?.reason !== 'text-request-used' &&
          error.details?.taskId !== receipt.taskId) {
        cacheSession(previous ?? session)
        throw error
      }
      if (alive.current) {
        setTask(null); setPollError(''); setMissingRequest(''); setRetry(value => value + 1)
      }
      remember(receipt)
      return null
    }
  }

  async function ensureDocument({ requireUnits = false } = {}) {
    if (session?.docId && !differs) return session
    const snapshot = { source, sourceLang, targetLang }
    const imported = await createTextTask('/documents/import', {
      contentBase64: encodeText(source), format: 'txt', language: sourceLang,
      title: source.trim().split(/\r\n|\n|\r/, 1)[0].slice(0, 72), origin: 'manual',
    }, null, 60000)
    if (!imported) return null
    const docId = imported.document?.id
    if (!docId && imported.taskId) {
      // TXT may queue behind a busy owner; keep the admitted ID rather than re-importing.
      const next = { docId: '', taskId: imported.taskId, sourceLang, targetLang }
      baseline(snapshot.source, sourceLang, targetLang)
      remember(next)
      setTask(null)
      return null
    }
    if (!docId) throw new Error('No document or task ID was returned. Check the task history.')
    const next = { docId, taskId: '', sourceLang, targetLang }
    baseline(snapshot.source, sourceLang, targetLang)
    if (!alive.current) { remember(next); return null }
    setDocument(imported.document)
    remember(next)
    if (requireUnits) await hydrate(next)
    return next
  }

  function translate(scope = 'all') {
    if (canDirect && (dirty || manual.trim()) && !globalThis.confirm(t('The translation has manual edits. Translating again replaces them. Continue?'))) return
    return act('translate', async () => {
      if (canDirect) setWhole(false)
      const current = await ensureDocument()
      if (!current) return
      const submitted = await createTextTask('/documents/' + enc(current.docId) + '/translate', {
        targetLang: current.targetLang, mode: canDirect ? 'direct' : 'careful',
        ...(!canDirect && scope === 'unit' && unitId ? { unitIds: [unitId] } : {}),
        ...(scope === 'failed' ? { retryFailedFrom: directId } :
          permitsOverrides && runModel ? { modelRef: modelReference(runModel), routesRevision: settings.value.revisions?.routes } : {}),
      }, current)
      if (!submitted) return
      const { taskId } = submitted
      if (!taskId) throw new Error('No translation task ID was returned. Check the task history.')
      setTask(null); setPollError('')
      remember({ ...current, taskId, unitId, requestId: undefined })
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
      if (!next || direct || !manual.trim()) return
      const parts = await allPages('/documents/' + enc(next.docId) + '/units', { targetLang: next.targetLang })
      const texts = parts.length === 1 ? [manual] : paragraphs(manual)
      if (texts.length !== parts.length) {
        setError('Source saved. The segment counts differ. Edit the unsaved translation below and try again, or save each segment separately.')
        return
      }
      const rows = await Promise.all(parts.map(part => detailFor(next.docId, part.id, next.targetLang)))
      let written = 0
      try {
        for (const [i, row] of rows.entries()) {
          if (visibleText(row) !== texts[i]) {
            if (row.draft || row.accepted)
              throw new Error(t('Segment {n} already has a translation. Review it in the editor before making changes.', { n: number(i + 1) }))
            await writeDraft(row, next.targetLang, texts[i])
          }
          written++
        }
      } catch (cause) {
        throw new Error(t('Reviewed or saved {n} segments. The remaining text is still in the editor. {error}', { n: number(written), error: errorText(cause) }))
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
    try { await navigator.clipboard.writeText(text); setCopied(t('Copied.')) }
    catch { setCopied(t('Clipboard unavailable. Select and copy the text manually.')) }
  }

  const canImport = Boolean(has('importDocument') && capabilities?.inputFormats?.includes('txt') &&
    source.trim() && sourceLang !== targetLang && loaded && languageReady && !inProgress)
  function downloadText() {
    const url = URL.createObjectURL(new Blob([output], { type: 'text/plain;charset=utf-8' }))
    const link = globalThis.document.createElement('a')
    link.href = url; link.download = 'ivoraige-translation.txt'; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function guardProjectLink(event) {
    if (dirty && !globalThis.confirm(t('Manual translation edits stay in this page. You can download them first. Leave anyway?'))) event.preventDefault()
  }
  const canTranslate = canImport && !pending && has('translate') && !(settings.value && !destination) && !invalidRun &&
    (canDirect || !dirty) && !(direct && directId && !differs && (directData.error || directData.loading))
  function chooseService(key) {
    const next = runChoices.find(item => item.key === key)
    if (!next || key === modelChoice) return
    pausePreview()
    setPreviewError('')
    setModelChoice(key)
    updateServicePreference?.({ last: modelReference(next) })
  }
  const canRewrite = has('ordinaryCandidate') && detail && range && !differs && !inProgress &&
    !invalidRun && !(settings.value && !destination)
  const wholeRows = !wholeData.loading && !wholeData.error && !differs && wholeData.value || []
  const wholeRowText = row => row.unit.id === unitId && detail ? edit : row.visibleText
  const wholeText = wholeRows.map(wholeRowText).filter(text => text.trim()).join('\n\n')
  const missingTranslation = wholeRows.some(row => !wholeRowText(row).trim())
  return <main className="ordinary-translation" aria-label={t('Text translation')}>
    <div className="ordinary-translation-bar" data-tour-target="translation" aria-label={t('Translation languages and actions')}>
      <div className="ordinary-language-pair" data-tour-compact="">
        <label><span>{t('Source language')}</span><Select disabled={inProgress || !loaded || !languageReady} value={sourceLang}
          onChange={event => changeLanguages(event.target.value, targetLang)}>
          {translationLanguages.map(([code]) => <option key={code} value={code}>{languageName(code)}</option>)}
        </Select></label>
        <Button variant="secondary" disabled={inProgress || !loaded || !languageReady || sourceLang === targetLang} title={t('Swap the source and target languages and keep the text')} onClick={() => changeLanguages(targetLang, sourceLang)}>{t('Swap languages')}</Button>
        <label><span>{t('Target language')}</span><Select disabled={inProgress || !loaded || !languageReady} value={targetLang}
          onChange={event => changeLanguages(sourceLang, event.target.value)}>
          {translationLanguages.map(([code]) => <option key={code} value={code}>{languageName(code)}</option>)}
        </Select></label>
      </div>
      <div className="ordinary-controls ordinary-submit">
        <Button disabled={!canTranslate} onClick={() => translate()}>{t('Translate')}</Button>
        {running && task && task.state !== 'succeeded' && <Button variant="secondary" disabled={!!busy} onClick={() => taskAction('cancel')}>{t('Cancel task')}</Button>}
      </div>
    </div>
    <div className="ordinary-service" aria-label={t('Translation service options')}>
      <label><span>{t('Translation service')}</span><Select value={modelChoice ?? ''}
        disabled={!permitsOverrides || inProgress || settings.loading || Boolean(settings.error) || !runChoices.length}
        title={destination ? translationServiceLabel(settings.value, destination) : undefined}
        onChange={event => chooseService(event.target.value)}>
        <option value="" disabled>{canGetSettings ? settings.loading || servicePreferenceLoading ? t('Loading services…') :
          permitsOverrides ? t('Select a translation service') : translationServiceLabel(settings.value, defaultModel) || t('Managed by the host')
          : t('Managed by the host')}</option>
        {modelChoice && !runModel && <option value={modelChoice} disabled>{t('Selected service unavailable')}</option>}
        {runChoices.map(item => <option key={item.key} value={item.key}>{translationServiceLabel(settings.value, item)}</option>)}
      </Select></label>
      {canGetSettings && !settings.loading && !settings.error && settings.value && !destination && !runChoices.length
        ? <p role="status" className="hint"><a data-ui="text-link" href="#/services">{t('Add a translation service')}</a></p>
        : canGetSettings && <a data-ui="text-link" href="#/services">{t('Manage services')}</a>}
      {canPreview && <a data-ui="text-link" href={'#' + translationPreviewSettingsPath}>{t('Preview settings')}</a>}
    </div>
    {canGetSettings && settings.error && <p role="status">{t('Could not load translation services. Reopen text translation to try again.')}</p>}
    {permitsOverrides && servicePreferenceError && <p role="status">{t('Could not load or save the service preference: {error}', { error: servicePreferenceError })}</p>}
    {modelChoice && !runModel && !settings.loading && <p role="status">{t('The selected service is unavailable. Choose another.')}</p>}
    {sourceLang === targetLang && <p role="status">{t('Choose different source and target languages.')}</p>}
    {task && !failed && <div className="ordinary-task" role="status">{status(task.state)} <a data-ui="text-link" href={'#' + taskPath(task.id)}>{t('View task')}</a>
      {task.kind === 'translate' && ['failed', 'paused'].includes(task.state) &&
        <Button variant="secondary" disabled={inProgress} onClick={() => taskAction('resume')}>{t('Resume task')}</Button>}
      {task.error?.message && <span>{task.error.message}</span>}
      {task.state === 'canceled' && <span>{t('Canceled. Requests already sent may still complete and incur charges.')}</span>}
    </div>}
    {failed > 0 ? <div className="ordinary-task" role="status" data-result="partial">
      <span>{t('{count} segments kept the original after a translation problem. Review them before using the result.',
        { count: number(failed) })}</span>
      <a data-ui="text-link" href={'#' + taskPath(directId)}>{t('View task')}</a>
      <Button variant="secondary" disabled={inProgress || !loaded || !has('translate') || !canDirect}
        onClick={() => translate('failed')} title={t('Retry with the service used for this task.')}>
        {t('Retry failed segments')}
      </Button>
    </div> : result?.coverage?.translated === 0 ? <p role="status" data-result="unchanged">{t('No translation needed')}</p>
      : result?.echo && <p role="status" data-result="echo">{t('The service returned the original text.')}</p>}
    {pollError && taskId && !canRetryRequest && (!task || task.state === 'succeeded') && <p role="status">
      {t('Checking task status failed. Check the original task before starting again.')}{' '}
      <a data-ui="text-link" data-original-task="" href={'#' + taskPath(taskId)}>{t('View task')}</a>
    </p>}
    {pollError && <ErrorBox message={pollError} onRetry={() => { setMissingRequest(''); setRetry(value => value + 1) }} />}
    {error && <ErrorBox message={error} />}
    {direct && directData.error && <ErrorBox message={directData.error} onRetry={() => setRetry(value => value + 1)} />}
    {differs && <p role="status">{t('The input or language has changed. Your next action uses the new text and preserves the saved source and revisions.')}</p>}
    <div className="ordinary-panels ordinary-editor">
      <section className="ordinary-pane">
        <div className="ordinary-pane-head"><label htmlFor="ordinary-source">{t('Source')}</label></div>
        <textarea id="ordinary-source" lang={sourceLang} data-ui="editor" disabled={inProgress || !loaded} value={source}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} onChange={event => {
          const value = event.target.value
          if (dirty) { guardChange(() => setSource(value)); return }
          setSource(value)
        }} placeholder={t('Enter or paste source text')} />
        <div className="ordinary-controls ordinary-pane-actions">
          {!session?.docId || differs ? <Button variant="secondary" disabled={!canImport} onClick={saveSource}>{t(direct ? 'Save source' : 'Save text')}</Button> : null}
          {session && <Button variant="secondary" disabled={inProgress} onClick={startFresh}>{t('New text')}</Button>}
        </div>
      </section>
      <section className="ordinary-pane">
        <div className="ordinary-pane-head">
          <label htmlFor="ordinary-result">{t('Translation')}{!direct && units.length > 1 && !differs ? t(' (current segment)') : ''}</label>
          {!direct && !differs && units.length > 1 && <label className="ordinary-segment"><span>{t('Segment')}</span><Select value={unitId} disabled={inProgress}
            onChange={event => guardChange(() => setUnitId(event.target.value))}>
            {units.map((item, i) => <option key={item.id} value={item.id}>{number(i + 1)} · {item.sourceText.slice(0, 44)}</option>)}
          </Select></label>}
        </div>
        <textarea id="ordinary-result" lang={targetLang} data-ui="editor" disabled={inProgress || !loaded || (direct ? !!directId && directData.loading && !directText :
            Boolean(session?.docId && !differs && !detail))} value={output}
          onChange={event => direct ? setDirectEdit(event.target.value) :
            session?.docId && !differs ? setEdit(event.target.value) : setManual(event.target.value)}
          placeholder={t('Edit the translation here')} onSelect={selectRange} onPointerUp={selectRange} onKeyUp={selectRange} />
        <div className="ordinary-controls ordinary-pane-actions">
          <Button variant="secondary" disabled={!output} onClick={() => copy(output)}>{t('Copy translation')}</Button>
          {canDirect && <Button variant="secondary" disabled={!output} onClick={downloadText}>{t('Download translation')}</Button>}
          {!direct && units.length > 1 && !differs &&
            <Button variant="secondary" onClick={() => setWhole(value => !value)}>{t(whole ? 'Hide full text' : 'View full text')}</Button>}
          {detail && !differs && <Button variant="secondary" disabled={!dirty || !edit.trim() || inProgress}
            onClick={saveResult}>{t('Save translation draft')}</Button>}
          {draft && !dirty && !differs && <Button variant="secondary" disabled={inProgress}
            onClick={acceptDraft}>{t('Accept this draft')}</Button>}
          {!canDirect && unit && units.length > 1 && !differs && <Button variant="secondary" disabled={!canTranslate} onClick={() => translate('unit')}>{t('Translate this segment')}</Button>}
          {undo !== null && <Button variant="secondary" disabled={inProgress} onClick={() => { setEdit(undo); setUndo(null); setCandidateId('') }}>{t('Undo acceptance')}</Button>}
        </div>
        {direct && dirty && <p className="hint">{t('Manual edits stay in this page. You can copy or download them.')}</p>}
        {!direct && has('ordinaryCandidate') && detail && !differs && <div className="ordinary-selection">
          <p className="hint">{t('Select a word or sentence on one line to request a replacement. The service receives the source segment, the selection, surrounding translation and any instructions.')}</p>
          <p className="hint">{destination
            ? t('Rewrite service: {service}', { service: translationServiceLabel(settings.value, destination) })
            : permitsOverrides ? t('Select an available service on the text translation page first.')
              : t('Rewrite uses the host’s default translation model.')}</p>
          {range && <label>{t('Instructions (optional)')}<input data-ui="input" value={instruction} maxLength={500}
            onChange={event => { cancelRewrite(); setRewrite(null); setInstruction(event.target.value) }} /></label>}
          <div className="ordinary-controls">
            <Button variant="secondary" disabled={!canRewrite || rewriteBusy} onClick={() => propose('word')}>{t('Replace selected words')}</Button>
            <Button variant="secondary" disabled={!canRewrite || rewriteBusy} onClick={() => propose('sentence')}>{t('Rewrite selected sentence')}</Button>
            {rewriteBusy && <Button variant="secondary" onClick={cancelRewrite}>{t('Cancel rewrite')}</Button>}
          </div>
        </div>}
      </section>
    </div>
    {previewSettingsTarget?.isConnected && createPortal(
      <section className="ordinary-preview-controls" aria-label={t('Live preview for this text')}>
        <PreviewSwitch preview={preview} checked={previewAuthorized} loading={previewConfig.loading && Boolean(previewModel)}
          disabled={!previewAuthorized && (!languageReady || !previewAvailable || inProgress || sourceLang === targetLang)}
          error={previewConfig.error} unverifiedGrant={Boolean(entryPreviewGrant)} onChange={enabled => {
            if (enabled) {
              setPreviewConsent(previewPolicy); setPreviewError(''); setPreviewPhase('idle')
            } else {
              if (entryPreviewGrant) revokeEntryPreview?.(entryPreviewGrant)
              pausePreview()
            }
          }} />
        {entryPreviewGrant && !previewEnabled &&
          <p className="hint">{t('Preview is paused for this text. Permission still applies to matching new texts.')}</p>}
      </section>, previewSettingsTarget)}
    {interactive && (previewEnabled || previewError) && <section className="ordinary-preview" aria-label={t('Live preview results')}>
      {previewError && <ErrorBox message={previewError} />}
      {previewEnabled && <p className="hint" role="status">{composing ? t('Waiting for input to finish.') : !previewSourceOK
        ? source.length > 16000 ? t('Source exceeds the preview limit of 16,000 characters.') : t('Enter source text to request a preview.') :
        previewPhase === 'loading' ? t('Loading preview…') : previewPhase === 'scheduled' ? t('Waiting for a pause in typing…') : t('Live preview is on.')}</p>}
        {previewResult?.stamp === previewStamp && previewEnabled && !composing && <section className="ordinary-candidate">
          <p>{t('Preview suggestion. Accept it to update the translation.')}</p><pre>{previewResult.text}</pre>
          <Button variant="secondary" onClick={() => {
            if (previewRef.current !== previewResult.stamp) return
            if (direct) setDirectEdit(previewResult.text)
            else if (!session?.docId || differs || units.length !== 1 || !detail) setManual(previewResult.text)
            else { setUndo(edit); setEdit(previewResult.text) }
            pausePreview()
          }}>{t('Accept preview')}</Button>{' '}
          <Button variant="secondary" onClick={() => copy(previewResult.text)}>{t('Copy preview')}</Button>
        </section>}
      </section>}
    {copied && <p role="status">{copied}</p>}
    {showWhole && <section className="ordinary-history" aria-label={t('Full translation')}>
      <h2>{t('Full translation')}</h2>
      {wholeData.loading && <p role="status">{t('Loading translated segments…')}</p>}
      {wholeData.error && <ErrorBox message={wholeData.error} onRetry={() => setWholeTick(value => value + 1)} />}
      {wholeRows.length > 0 && <ol>{wholeRows.map(row => <li key={row.unit.id}>
        <pre>{wholeRowText(row) || t('(no saved translation)')}</pre>
        {row.draft && <p className="hint">{row.hasSavedDraft ? t('Draft saved and awaiting acceptance.') : t('There is a pending suggestion.')}</p>}
        <Button variant="secondary" disabled={inProgress} onClick={() => guardChange(() => setUnitId(row.unit.id))}>{t('Edit this segment')}</Button>
      </li>)}</ol>}
      <Button variant="secondary" disabled={!wholeText} onClick={() => copy(wholeText)}>
        {missingTranslation ? t('Copy available segments') : t('Copy full text')}
      </Button>
      {missingTranslation && <p className="hint">{t('Empty segments are omitted when copying.')}</p>}
    </section>}
    {rewrite && rewrite.stamp === editIdentity && !differs && <section className="ordinary-candidate" aria-label={t('Suggested rewrite')}>
      <h2>{t('Suggested rewrite')}</h2>
      <Change before={rewrite.before.slice(rewrite.start, rewrite.end)} after={rewrite.replacement} />
      <Button variant="secondary" disabled={inProgress} onClick={() => applyRewrite(rewrite)}>{t('Accept suggested rewrite')}</Button>
      {' '}<Button variant="secondary" onClick={() => setRewrite(null)}>{t('Reject suggested rewrite')}</Button>
    </section>}
    {manual && session?.docId && !differs && <details>
      <summary>{t('Unsaved translation')}</summary>
      <label>{t('Unsaved text')}<textarea data-ui="editor" lang={targetLang} value={manual} disabled={inProgress} onChange={event => setManual(event.target.value)} /></label>
      <Button variant="secondary" disabled={inProgress || !manual.trim()} onClick={saveSource}>{t('Save as draft')}</Button>
      <Button variant="secondary" onClick={() => copy(manual)}>{t('Copy unsaved text')}</Button>
    </details>}
    {candidate && !differs && <section className="ordinary-candidate" aria-label={t('Translation suggestion')}>
      <h2>{t('Translation suggestion')}</h2>
      <Change before={edit} after={candidate.text} />
      <Button disabled={inProgress} variant="secondary" onClick={() => {
        setUndo(edit); setEdit(candidate.text); setCandidateId(candidate.id)
      }}>{t('Use in editor')}</Button>
      {' '}<Button disabled={inProgress} variant="secondary" onClick={() => setCandidateId(candidate.id)}>{t('Dismiss for now')}</Button>
    </section>}
    {history.length > 0 && !differs && <details className="ordinary-history"><summary>{t('Segment revision history')}</summary>
      <ol>{[...history].reverse().map(row => <li key={row.id}>
        <pre>{row.text}</pre>
        <Button variant="secondary" disabled={inProgress} onClick={() => { setUndo(edit); setEdit(row.text) }}>{t('Load in editor')}</Button>
      </li>)}</ol>
    </details>}
    {document && !differs && <footer className="ordinary-links">
      {document.projectId && <a data-ui="text-link" onClick={guardProjectLink}
        href={'#' + projectDocumentPath(document.projectId, document.id, directId ? { taskId: directId } : {})}>{t('Open document in project')}</a>}
      {has('addProjectDocument') && <ProjectDocumentJoin sourceDocument={document}
        candidateVersion={projectCandidateVersion} disabled={inProgress || !direct && dirty}
        onJoined={setDocument} onOpenProject={guardProjectLink} />}
    </footer>}
  </main>
}
