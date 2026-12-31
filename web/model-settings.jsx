import { useLocale } from './interface-locale.jsx'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Select, Toast } from './ui.jsx'
import { ModelTrial } from './model-trial.jsx'
import { serviceKey } from '../src/translation-selection.mjs'
import { isTranslationTimeout, MAX_TRANSLATION_TIMEOUT_MS } from '../src/request-timeout.mjs'
import { emptyModelForm, modelDraftDirty, modelForm, modelSettingsPath, modelSettingsRequest,
  modelSettingsView, formForPresetChoice, sharedRouteModels, shouldReplaceModelDraft,
  mayApplyModelRead, savedModelPathAfterSave, formForProviderChange,
  formForModelChange, changesSharedConnection, connectionSettingsPath } from './model-settings-state.mjs'

const LIST_PATH = '/settings/models'
const CONNECTIONS_PATH = LIST_PATH + '?tab=connections'
const subsetLabel = impact => impact.tasks.length < impact.taskCount ? '（最多显示 25 条）' : ''
const withDestinationConfirmation = (body, impact) =>
  impact.destination?.requiresConfirmation ? { ...body, allowCredentialDestinationChange: true } : body

function credentialLabel(t, settings, provider, models) {
  if (models.length && models.every(item => item.credentialRequired === false)) return t('No credentials required')
  const credential = settings.credentials?.[provider]
  return credential?.exists || credential?.configured ? t('Credentials configured') : t('Credentials not configured')
}

export function Settings({ serviceOffer, touring, api, useRemote, Button, ErrorBox, onGuardChange, capabilities,
  available = true, refreshKey = 0, pagePath = LIST_PATH, onPagePathChange, confirmDiscard, refreshCapabilities, fullWorkspace = false }) {
  const { t } = useLocale()
  const [settings, setSettings] = useState(null)
  const [trial, setTrial] = useState('')
  const canTrial = available && capabilities?.operations?.some(op => op.id === 'trialTranslation' && op.available)
  const [loadError, setLoadError] = useState('')
  const [readTick, setReadTick] = useState(0)
  const data = { value: settings, error: loadError, setValue: setSettings }
  const view = modelSettingsView(pagePath)
  const viewKey = JSON.stringify(view)
  const connectionEdit = view.kind === 'connection-edit'
  const editing = view.kind === 'edit' || view.kind === 'new' || connectionEdit
  const viewForm = source => connectionEdit ? modelForm(source, view.provider, '') :
    view.kind === 'edit' ? modelForm(source, view.provider, view.model) :
      view.connection ? { ...emptyModelForm(!!source.runtimeTimeout), newConnection: true } : emptyModelForm(!!source.runtimeTimeout)
  const [form, setForm] = useState(emptyModelForm)
  const [baseline, setBaseline] = useState(emptyModelForm)
  const [presetId, setPresetId] = useState('')
  const [tab, setTab] = useState('model')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [reloadNeeded, setReloadNeeded] = useState(false)
  const [review, setReview] = useState(null)
  const [draftRevisions, setDraftRevisions] = useState(null)
  const initializedView = useRef('')
  const successNavigation = useRef('')
  const mountedView = useRef(false)
  const requestVersion = useRef(0)
  const impactPanel = useRef(null)
  const impactTrigger = useRef(null)
  const alive = useRef(true)
  const availableRef = useRef(available)
  availableRef.current = available
  const confirmRef = useRef(false)
  const currentView = useRef(viewKey)
  currentView.current = viewKey

  useEffect(() => () => { alive.current = false; requestVersion.current += 1 }, [])
  useEffect(() => {
    if (!available) return
    let current = true
    const startedVersion = requestVersion.current
    const startedView = viewKey
    const canApply = () => mayApplyModelRead({ active: current, available: availableRef.current,
      startedVersion, currentVersion: requestVersion.current, startedView, currentView: currentView.current })
    api('/settings/modelconfig').then(result => {
      if (canApply()) { setSettings(result.settings); setLoadError('') }
    }, failure => { if (canApply()) setLoadError(failure.message) })
    return () => { current = false }
  }, [api, available, refreshKey, readTick])
  useEffect(() => {
    if (!available) {
      setReview(null)
      requestVersion.current += 1
      setSecret('')
      setBusy('')
    }
  }, [available])
  useEffect(() => {
    if (mountedView.current) requestVersion.current += 1
    else mountedView.current = true
    const keepSuccess = successNavigation.current === viewKey
    successNavigation.current = ''
    // Saving changes the detail URL, but does not submit the credential draft.
    if (!keepSuccess) { setSecret(''); setMessage(''); setTab(connectionEdit ? 'provider' : 'model') }
    setBusy(''); setError(''); setReloadNeeded(false); setReview(null)
    setTrial('')
  }, [viewKey])
  useLayoutEffect(() => {
    if (!shouldReplaceModelDraft({ available, settings, initializedView: initializedView.current,
      viewKey, form, baseline, secret })) return
    const next = viewForm(settings)
    setReview(null)
    initializedView.current = viewKey
    setForm(next); setBaseline(next); setDraftRevisions(settings.revisions); setPresetId('')
  }, [settings, viewKey, available])

  useEffect(() => { if (review) impactPanel.current?.focus() }, [review])
  const dirty = editing && modelDraftDirty(form, baseline, secret)
  useLayoutEffect(() => { onGuardChange?.({ dirty, busy: !!busy || confirming }) }, [dirty, busy, confirming, onGuardChange])
  useLayoutEffect(() => () => onGuardChange?.({ dirty: false, busy: false }), [onGuardChange])
  useEffect(() => {
    if (!dirty && !busy && !confirming) return
    const warn = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, busy, confirming])

  const guard = async () => {
    if (busy || confirmRef.current) return false
    if (!dirty) return true
    confirmRef.current = true
    setConfirming(true)
    try {
      const approved = await confirmDiscard?.(secret ? '有未保存的模型设置和凭据输入。离开将丢弃这些内容，确定继续吗？'
        : '有未保存的模型设置。离开将丢弃这些内容，确定继续吗？')
      return alive.current && availableRef.current && !!approved
    } finally {
      confirmRef.current = false
      if (alive.current) setConfirming(false)
    }
  }
  const go = async next => {
    if (!(await guard())) return
    requestVersion.current += 1
    setSecret('')
    initializedView.current = ''
    onPagePathChange?.(next)
  }
  const update = (field, value) => {
    if (['provider', 'credentialRef'].includes(field)) setSecret('')
    if (['provider', 'model'].includes(field)) setPresetId('')
    setError(''); setMessage(''); setReview(null)
    setForm(current => {
      if (!current.newConnection && field === 'provider')
        return formForProviderChange(data.value, data.value?.presets ?? [], current, value)
      if (!current.newConnection && field === 'model')
        return formForModelChange(data.value, current, value)
      return { ...current, [field]: value }
    })
  }
  const presets = data.value?.presets ?? []
  const preset = presets.find(item => item.id === presetId)
  const providerPreset = presets.find(item => item.defaults.provider === form.provider)
  const activePreset = form.newConnection ? null : (preset ?? providerPreset)
  const catalogModel = activePreset?.models?.find(item => item.id === form.model)
  const choosePreset = async id => {
    if (!(await guard())) return
    setPresetId(id); setSecret(''); setReview(null)
    const selected = presets.find(item => item.id === id)
    setForm(selected ? formForPresetChoice(data.value, selected) : emptyModelForm(!!data.value?.runtimeTimeout))
    setMessage(''); setError('')
  }
  const reload = async () => {
    if (!available || busy || !(await guard())) return
    const version = ++requestVersion.current
    setBusy('reload'); setError(''); setReview(null)
    try {
      const settings = (await api('/settings/modelconfig')).settings
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      data.setValue(settings)
      setLoadError('')
      const next = viewForm(settings)
      setForm(next); setBaseline(next); setDraftRevisions(settings.revisions); setSecret(''); setPresetId('')
      setReloadNeeded(false)
      setMessage('已重新读取设置；请核对后再保存。')
    } catch (failure) {
      if (alive.current && version === requestVersion.current) setError(failure.message)
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }
  const saveReviewed = async (select, body) => {
    if (!available || busy || confirmRef.current || !data.value || !draftRevisions) return
    setReview(null)
    const version = ++requestVersion.current
    setBusy(select ? 'save-select' : 'save'); setError(''); setMessage('')
    try {
      const result = await api('/settings/modelconfig', { method: 'PATCH', body })
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      data.setValue(result.settings)
      setLoadError('')
      const saved = { provider: result.settings.createdConnectionId ?? body.provider, model: body.model }
      const next = modelForm(result.settings, saved.provider, saved.model)
      setForm(next); setBaseline(next); setDraftRevisions(result.settings.revisions); setReloadNeeded(false)
      setMessage(select ? '模型已保存，并设为当前翻译模型。' : '模型已保存；当前翻译模型保持原选择。')
      const target = touring && !secret ? LIST_PATH : view.connection ? CONNECTIONS_PATH : savedModelPathAfterSave(view, saved)
      if (touring) refreshCapabilities?.()
      if (target) {
        successNavigation.current = JSON.stringify(modelSettingsView(target))
        onPagePathChange?.(target)
      }
    } catch (failure) {
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      const partial = !!failure.details?.partialSave
      const stale = failure.code === 'CONFLICT'
      setReloadNeeded(partial || stale)
      setError(partial
        ? `提供商配置已写入，但模型记录${select ? '和当前选择' : ''}尚未完成写入。重读后模型仍可能出现在列表中；请核对设置与当前选择。${failure.message}`
        : stale ? `设置已在别处变更。${failure.message} 请重新读取并核对后再保存。` : failure.message)
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }
  const inspect = async (kind, target, body, onlyDestination = false) => {
    if (!available || busy || confirmRef.current || !data.value || reloadNeeded) return
    const version = ++requestVersion.current
    impactTrigger.current = document.activeElement
    setReview(null); setBusy('inspect'); setError(''); setMessage('')
    try {
      const { impact } = await api('/settings/modelconfig/impact', { method: 'POST', body: {
        ...target, ...(body?.baseURL !== undefined ? { candidateBaseURL: body.baseURL } : {}),
      } })
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      if (body && (impact.revisions.routes !== body.routesRevision ||
          impact.revisions.selected !== body.selectedRevision)) {
        setReloadNeeded(true); setError('设置已在别处变更，请重新读取并核对后再保存。')
        return
      }
      if (onlyDestination && !impact.destination?.requiresConfirmation) return saveReviewed(body.select, body)
      setReview({ kind, target, impact, body })
    } catch (failure) {
      if (alive.current && version === requestVersion.current) setError(failure.message)
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }
  const save = async select => {
    if (!available || busy || confirmRef.current || !data.value || !draftRevisions) return
    let body
    try { body = modelSettingsRequest(form, draftRevisions, select) }
    catch (failure) { setError(failure.message); return }
    if (changesSharedConnection(data.value, form)) {
      return inspect('change', { connectionId: form.provider }, body)
    }
    // A provider may inherit a catalog destination and auth before its
    // first ivoraige route is saved. Ask the kernel even when routes is empty.
    if (!body.newConnection && body.baseURL && !Object.hasOwn(data.value.routes ?? {}, form.provider)) {
      return inspect('change', { connectionId: form.provider }, body, true)
    }
    return saveReviewed(select, body)
  }
  const inspectConnectionEdit = () => {
    if (!draftRevisions) return
    const body = { connectionId: view.provider, routesRevision: draftRevisions.routes, selectedRevision: draftRevisions.selected }
    const saved = modelForm(data.value, view.provider, '')
    for (const field of ['api', 'baseURL', 'credentialRef', 'reasoning']) {
      if (form[field].trim() !== saved[field].trim()) body[field] = form[field].trim() || null
    }
    if (form.thinkingFormat.trim() !== saved.thinkingFormat.trim()) {
      const compat = { ...form.compat }
      if (form.thinkingFormat.trim()) compat.thinkingFormat = form.thinkingFormat.trim()
      else delete compat.thinkingFormat
      body.compat = compat
    }
    void inspect('connection-edit', { connectionId: view.provider }, body)
  }
  const saveConnection = async () => {
    if (!available || busy || confirmRef.current || review?.kind !== 'connection-edit') return
    const version = ++requestVersion.current
    setBusy('connection-save'); setError(''); setMessage('')
    try {
      const result = await api('/settings/modelconfig/connection', { method: 'PATCH',
        body: withDestinationConfirmation(review.body, review.impact) })
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      const next = viewForm(result.settings)
      setReview(null); setSettings(result.settings); setLoadError('')
      setForm(next); setBaseline(next); setDraftRevisions(result.settings.revisions); setMessage('已保存共享连接，模型选择不变。')
    } catch (failure) {
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      setReview(null); setError(failure.message); setReloadNeeded(failure.code === 'CONFLICT')
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }
  const removeReviewed = async () => {
    if (!available || busy || confirmRef.current || !review || review.kind !== 'remove' ||
        review.impact.blockers.length) return
    const { target, impact } = review
    const version = ++requestVersion.current
    setBusy('remove'); setError(''); setMessage('')
    try {
      const result = await api('/settings/modelconfig/remove', { method: 'POST', body: {
        ...target, selectedRevision: impact.revisions.selected, routesRevision: impact.revisions.routes,
      } })
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      setReview(null); data.setValue(result.settings); setLoadError('')
      setMessage(target.model ? '已移除此模型；连接和凭据未删除。' : '已移除此连接；历史记录和凭据未删除。')
    } catch (failure) {
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      setReview(null); setError(failure.message)
      setReloadNeeded(failure.code === 'CONFLICT' || failure.code === 'PRECONDITION_FAILED' ||
        !!failure.details?.partialSave)
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }
  const clearSelection = async () => {
    if (!available || busy || confirmRef.current || !data.value || reloadNeeded) return
    const version = ++requestVersion.current
    setReview(null); setBusy('clear-selection'); setError(''); setMessage('')
    try {
      const result = await api('/settings/modelconfig/clear-selection', { method: 'POST', body: {
        selectedRevision: data.value.revisions.selected,
      } })
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      data.setValue(result.settings); setLoadError('')
      setMessage('已清除当前翻译模型。')
    } catch (failure) {
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      setError(failure.message); setReloadNeeded(failure.code === 'CONFLICT')
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }
  const select = async item => {
    if (!available || busy || confirmRef.current || !data.value) return
    const version = ++requestVersion.current
    setBusy('select'); setError(''); setMessage('')
    try {
      const result = await api('/settings/modelconfig', { method: 'PATCH', body: {
        provider: item.provider, model: item.model, selectOnly: true,
        selectedRevision: data.value.revisions.selected,
      } })
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      data.setValue(result.settings)
      setLoadError('')
      setMessage(`当前翻译模型：${connectionName(item.provider)} / ${item.model}`)
    } catch (failure) {
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      setError(failure.message)
      setReloadNeeded(failure.code === 'CONFLICT')
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }
  const saveSecret = async () => {
    if (!available || busy || confirmRef.current || !secret || !form.credentialRef) return
    const version = ++requestVersion.current
    setBusy('secret'); setError(''); setMessage('')
    try {
      await api('/settings/credentials', { method: 'PUT', body: { ref: form.credentialRef, value: secret } })
      if (!alive.current || version !== requestVersion.current || currentView.current !== viewKey) return
      setSecret('')
      setMessage('凭据已保存。')
      refreshCapabilities?.()
      try {
        const refreshed = (await api('/settings/modelconfig')).settings
        if (alive.current && version === requestVersion.current && currentView.current === viewKey) {
          data.setValue(refreshed)
          setLoadError('')
        }
      } catch (failure) {
        if (alive.current && version === requestVersion.current) {
          setError(`凭据已保存，但状态刷新失败：${failure.message}。请重新读取设置。`)
          setReloadNeeded(true)
        }
      }
    } catch (failure) {
      if (alive.current && version === requestVersion.current && currentView.current === viewKey) setError(failure.message)
    } finally { if (alive.current && version === requestVersion.current) setBusy('') }
  }

  const selected = data.value?.selected
  const connections = data.value?.connections ?? []
  const currentConnection = connections.find(connection => connection.id === form.provider)
  const connectionName = id => {
    const connection = connections.find(item => item.id === id)
    if (!connection?.explicit) return id
    let endpoint = data.value?.routes?.[id]?.baseURL
    try { const url = new URL(endpoint); endpoint = url.origin + url.pathname } catch { endpoint = '' }
    return [connection.provider, endpoint, connection.id.slice('ivoraige-connection-'.length, 28)].filter(Boolean).join(' · ')
  }
  const changeConnection = async value => {
    if (!(await guard())) return
    setPresetId(''); setSecret(''); setMessage(''); setError(''); setReview(null)
    const newForm = emptyModelForm(!!data.value?.runtimeTimeout)
    setForm(value === 'new' ? { ...newForm, newConnection: true } :
      value === 'legacy' ? newForm : modelForm(data.value, value.slice('existing:'.length), ''))
  }
  const providerField = connectionEdit || currentConnection?.explicit && !form.newConnection
    ? <p>连接：{connectionName(form.provider)}</p>
    : <label>{form.newConnection ? '提供商标识（可与其他连接相同）' : '提供商标识'}<input data-ui="input" value={form.provider} onChange={event => update('provider', event.target.value)} placeholder="例如 deepseek"/></label>
  const canSave = !!(form.provider.trim() && form.model.trim() && (String(form.timeoutMs).trim() === '' || isTranslationTimeout(Number(form.timeoutMs)))) &&
    (!form.newConnection || !!(form.api.trim() && form.baseURL.trim())) &&
    !busy && !confirming && !reloadNeeded && available
  const savedCredentialRef = data.value?.routes?.[form.provider]?.apiKeyEnv
  const credentialStatus = !form.newConnection && form.credentialRef === savedCredentialRef
    ? data.value?.credentials?.[form.provider] : null
  const affected = form.newConnection ? [] : sharedRouteModels(data.value, form.provider)
  const identityChanged = view.kind === 'edit' &&
    (view.provider !== form.provider || view.model !== form.model)
  const retryRead = () => { setLoadError(''); setReadTick(value => value + 1) }

  return <div className="model-settings">
    {touring && pagePath !== '/services' && <Button variant="text-link" disabled={!!busy || confirming}
      onClick={() => go(LIST_PATH)}>{t('Return to tour')}</Button>}
    {!available && <div className="notice error" role="alert">模型设置组件已卸载，当前不可保存。非秘密输入保留供核对。</div>}
    <ErrorBox message={error || data.error} onRetry={!error && data.error && available ? retryRead : undefined}/>
    {reloadNeeded && <Button variant="secondary" disabled={!available || !!busy || confirming} onClick={reload}>重新读取设置</Button>}
    {message && <Toast>{message}</Toast>}
    {message && secret && <p className="hint">{t('The API key is still unsaved. Choose Save credentials to store it.')}</p>}
    {review && <section className="notice" aria-label="连接引用影响" tabIndex={-1} ref={impactPanel}>
      <h3>{review.kind !== 'remove' ? '核对共享连接变更' : review.target.model ? '核对模型移除' : '核对连接移除'}</h3>
      <p>{connectionName(review.target.connectionId)}{review.target.model ? ' / ' + review.target.model : ''}</p>
      {review.impact.models.length > 0 && <p>{t('Models using this connection: {models}.',
        { models: review.impact.models.join('、') })}</p>}
      {review.impact.formalModel && <p>当前翻译模型：{review.impact.formalModel}。</p>}
      {review.impact.taskReferencesAvailable && review.impact.taskCount > 0 &&
        <p>{review.impact.resumableCount > 0
          ? t('{count} related translation tasks, {resumable} unfinished or resumable.',
            { count: review.impact.taskCount, resumable: review.impact.resumableCount })
          : t('{count} related translation tasks.', { count: review.impact.taskCount })}</p>}
      {review.impact.tasks.length > 0 && <details><summary>查看记录的任务引用{subsetLabel(review.impact)}</summary>
        <ul>{review.impact.tasks.map(task => <li key={task.id}>{task.id} · {task.model} · {task.state}</li>)}</ul></details>}
      {(!review.impact.taskReferencesAvailable || review.impact.taskCount > 0) &&
        <p>{t('History and credentials stay saved. Tasks using the old configuration may need it restored to continue.')}</p>}
      {review.kind !== 'remove' && review.impact.destination?.requiresConfirmation &&
        <p>确认后，后续调用可向新地址 <strong>{review.impact.destination.origins
          .map(origin => origin ?? '由提供商解析的端点').join('、')}</strong> 使用此连接的凭据
          {review.body.credentialRef || (review.body.credentialRef === undefined &&
            data.value?.routes?.[review.target.connectionId]?.apiKeyEnv)
            ? '（' + (review.body.credentialRef || data.value.routes[review.target.connectionId].apiKeyEnv) + '）'
            : '（包括适配器可取得的账户或环境凭据）'}。保存本身不发出模型请求，也不启用预览。</p>}
      {review.kind === 'remove' && review.impact.blockers.length > 0 && <ul>
        {review.impact.blockers.map(reason => <li key={reason}>{({
          'not-configured': '对象已不存在，请重新读取设置。',
          'formal-default': '先在「模型」页切换或清除当前翻译模型。',
          inherited: '此配置由宿主配置继承，请在其来源处修改。',
          'last-declared-model': '当前连接无法保留空的模型列表。请先添加其他模型，或明确移除整个连接。',
        })[reason]}</li>)}
      </ul>}
      <div className="row model-settings-actions">
        {review.kind === 'change' ? <Button disabled={!available || !!busy}
          onClick={() => saveReviewed(review.body.select,
            withDestinationConfirmation(review.body, review.impact))}>
          确认影响并保存{review.body.select ? '为当前翻译模型' : ''}</Button> :
          review.kind === 'connection-edit' ? <Button disabled={!available || !!busy} onClick={saveConnection}>确认影响并保存连接</Button> :
          <Button disabled={!available || !!busy || review.impact.blockers.length > 0} onClick={removeReviewed}>确认移除</Button>}
        <Button variant="quiet" disabled={!!busy} onClick={() => {
          setReview(null); impactTrigger.current?.focus()
        }}>取消确认</Button>
      </div>
    </section>}
    {!data.value ? <div className="skeleton">{!available ? '模型设置组件已卸载，无法读取设置。'
      : data.error ? '设置读取失败。请点击重试。' : '正在读取设置…'}</div> : !editing ? <>
      {view.kind === 'list' && serviceOffer}
      <nav className="tabs" aria-label={t('Models and connections')}>
        {[['list', t('Models'), LIST_PATH], ['connections', t('Provider connections'), CONNECTIONS_PATH]].map(([kind, label, target]) =>
          <button key={kind} type="button" data-ui="navigation" aria-pressed={view.kind === kind}
            className={view.kind === kind ? 'selected' : undefined} disabled={!!busy || confirming}
            onClick={() => { if (view.kind !== kind) void go(target) }}>{label}</button>)}
      </nav>
      {view.kind === 'connections' ? <>
        <div className="settings-heading"><h2>提供商连接</h2>{!fullWorkspace && <p>这里显示已配置的连接、凭据状态和引用它的模型。浏览不会测试连接。</p>}</div>
        <div className="row model-settings-actions"><Button disabled={!available || !!busy || confirming}
          onClick={() => go(connectionSettingsPath())}>添加连接</Button></div>
        {connections.length === 0 && <p className="muted">尚无已配置连接。</p>}
        {connections.map(connection => {
          const models = sharedRouteModels(data.value, connection.id)
          return <div className="saved-model" key={connection.id}>
            <div><strong>{connectionName(connection.id)}</strong><small>
              {credentialLabel(t, data.value, connection.id, models)} · {models.length} 个模型
            </small></div>
            <div className="row">{models.map(item => <Button variant="secondary" key={item.model}
              disabled={!available || !!busy || confirming}
              onClick={() => go(modelSettingsPath(item.provider, item.model))}>{item.model}</Button>)}
              <Button variant="secondary" disabled={!available || !!busy || confirming}
                onClick={() => go(connectionSettingsPath(connection.id))}>编辑连接</Button>
              <Button variant="quiet" disabled={!available || !!busy || confirming || reloadNeeded}
                onClick={() => inspect('remove', { connectionId: connection.id })}>核对移除连接</Button></div>
          </div>
        })}
      </> : <>
      <div data-tour-target="models">
        <div className="settings-heading" data-tour-compact=""><h2>{t('Saved models')}</h2>
          <p>{t('Translation model: {model}', { model: selected ?
            `${connectionName(selected.provider)} / ${selected.model}` : t('Not selected') })}</p></div>
        <div className="row model-settings-actions"><Button disabled={!available || !!busy || confirming} onClick={() => go(modelSettingsPath())}>{t('Add model')}</Button>
          {selected && !touring && <Button variant="quiet" disabled={!available || !!busy || confirming || reloadNeeded}
            onClick={clearSelection}>{t('Clear translation model')}</Button>}</div>
      </div>
      {(data.value.savedModels ?? []).map(item => {
        const active = selected?.provider === item.provider && selected?.model === item.model
        const key = serviceKey(item)
        const expanded = canTrial && trial === key
        return <div className="saved-model saved-service" key={key}>
          <div><strong>{item.model}</strong><small>{[connectionName(item.provider), credentialLabel(t, data.value, item.provider, [item]),
            active && t('Current translation model')].filter(Boolean).join(' · ')}</small></div>
          <div className="row">
            {canTrial && <Button variant="secondary" aria-expanded={expanded}
              aria-label={t('Test translation with {name}', { name: connectionName(item.provider) + ' / ' + item.model })}
              disabled={!!busy || confirming || !!review || reloadNeeded}
              onClick={() => setTrial(expanded ? '' : key)}>{t('Test translation')}</Button>}
            <Button variant="secondary" disabled={!available || !!busy || confirming} onClick={() => go(modelSettingsPath(item.provider, item.model))}>{t('View or edit')}</Button>
            <Button variant="secondary" disabled={!available || active || !!busy || confirming || reloadNeeded} onClick={() => select(item)}>{t('Use for translation')}</Button>
            <Button variant="quiet" disabled={!available || !!busy || confirming || reloadNeeded}
              onClick={() => inspect('remove', { connectionId: item.provider, model: item.model })}>{t('Review removal')}</Button></div>
          {expanded && <ModelTrial key={JSON.stringify(data.value.revisions)} api={api} item={item}
            disabled={!!busy || confirming || !!review || reloadNeeded} revisions={data.value.revisions}
            reload={reload} />}
        </div>
      })}
      {!data.value.savedModels?.length && <p className="muted">{t('No saved models. Add a model to use it for translation.')}</p>}
      </>}
    </> : <>
      <div className="settings-heading"><button data-ui="text-link" disabled={!!busy || confirming}
        onClick={() => go(connectionEdit || view.connection ? CONNECTIONS_PATH : LIST_PATH)}>← 返回{connectionEdit || view.connection ? '连接' : '模型'}列表</button>
        <h2>{connectionEdit ? '编辑连接' : view.connection ? '添加连接' : view.kind === 'new' ? '添加模型' : '编辑 ' + view.model}</h2>
        {!fullWorkspace && <p>同一个连接下的模型共享端点和凭据引用；同一个提供商可以配置多个独立连接。</p>}</div>
      {connectionEdit && !currentConnection && <p role="status" className="notice">原连接不存在，请从连接列表重新选择。</p>}
      {identityChanged && <p className="hint">更改提供商标识或模型 ID 会保存为另一个模型；原模型仍保留在列表中。</p>}
      <nav className="tabs" aria-label="模型设置分类">
        {[[connectionEdit ? null : 'model', view.connection ? '初始模型' : '模型'], ['provider', '提供商'], ['credential', '凭据']]
          .filter(([id]) => id).map(([id, label]) =>
          <button key={id} type="button" aria-pressed={tab === id} disabled={confirming} data-ui="navigation" className={tab === id ? 'selected' : undefined}
            onClick={() => setTab(id)}>{label}</button>)}
      </nav>
      {tab === 'model' && !connectionEdit && <div>
        {view.kind === 'new' && !view.connection && <label className="preset-picker">连接<Select
          value={form.newConnection ? 'new' : currentConnection ? 'existing:' + currentConnection.id : 'legacy'}
          disabled={!available || !!busy || confirming} onChange={event => changeConnection(event.target.value)}>
          <option value="legacy">使用提供商预设或手动配置</option>
          <option value="new">新建独立连接</option>
          {connections.map(connection => <option key={connection.id} value={'existing:' + connection.id}>{connectionName(connection.id)}</option>)}
        </Select></label>}
        {view.kind === 'new' && !form.newConnection && !currentConnection && <label className="preset-picker">提供商预设<Select value={presetId} disabled={!available || !!busy || confirming} onChange={event => choosePreset(event.target.value)}>
          <option value="">手动配置</option>{presets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</Select></label>}
        {form.newConnection && <p className="hint">连接需要至少一个已声明模型。填写模型 ID、容量，再到“提供商”填写 API 类型、端点及凭据引用。</p>}
        {activePreset?.note && <p className="hint">{activePreset.note}</p>}
        <fieldset className="model-fields" disabled={!available || !!busy || confirming}><div className="form-grid">
          {providerField}
          <label>模型 ID<input data-ui="input" list="model-suggestions" value={form.model} onChange={event => update('model', event.target.value)} placeholder="服务实际支持的模型 ID"/>
            <datalist id="model-suggestions">{activePreset?.models?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</datalist></label>
          <p className="model-settings-field-group">{t('Model capacity and request settings')}</p>
          <label>请求超时 (ms)<input data-ui="input" type="number" min="1" max={MAX_TRANSLATION_TIMEOUT_MS}
            value={form.timeoutMs} onChange={event => update('timeoutMs', event.target.value)}/>
            {settings?.runtimeTimeout && <small className="muted">{form.timeoutMs === ''
              ? `继承${settings.runtimeTimeout.timeoutSource === 'global' ? '全局' : '内置'}默认：${settings.runtimeTimeout.timeoutMs} ms`
              : '当前模型的显式超时；留空可恢复继承。'}</small>}</label>
          <label>上下文窗口<input data-ui="input" type="number" min="1" value={form.contextWindow} onChange={event => update('contextWindow', event.target.value)} placeholder={catalogModel?.contextWindow ? t('Catalog default: {value}', { value: catalogModel.contextWindow }) : t('Enter the model capacity')}/></label>
          <label>最大 token<input data-ui="input" type="number" min="1" value={form.maxTokens} onChange={event => update('maxTokens', event.target.value)} placeholder={catalogModel?.maxTokens ? t('Catalog default: {value}', { value: catalogModel.maxTokens }) : t('Enter the model capacity')}/></label>
        </div></fieldset>
      </div>}
      {tab === 'provider' && <div>
        {affected.length > 0 && <p className="hint">{t('Changing this connection affects: {models}.',
          { models: affected.map(item => item.model).join('、') })}</p>}
        <fieldset className="model-fields" disabled={!available || !!busy || confirming}><div className="form-grid">
          {providerField}
          <label>API 类型<input data-ui="input" value={form.api} onChange={event => update('api', event.target.value)} placeholder={catalogModel ? `目录默认：${catalogModel.api}` : '例如 openai-completions'}/></label>
          <label>端点 URL<input data-ui="input" value={form.baseURL} onChange={event => update('baseURL', event.target.value)} placeholder={catalogModel ? `目录默认：${catalogModel.baseURL}` : '自定义端点 URL'}/></label>
          <label>凭据引用<input data-ui="input" value={form.credentialRef} onChange={event => update('credentialRef', event.target.value)} placeholder="例如 DEEPSEEK_API_KEY"/></label>
          <p className="model-settings-field-group">{t('Advanced compatibility settings')}</p>
          <label>推理模式<input data-ui="input" list={catalogModel?.reasoningLevels?.length ? 'catalog-reasoning-levels' : undefined} value={form.reasoning} onChange={event => update('reasoning', event.target.value)} placeholder={t('Provider default')}/>
            {catalogModel?.reasoningLevels?.length > 0 && <>
              <datalist id="catalog-reasoning-levels">{catalogModel.reasoningLevels.map(level => <option key={level} value={level}/>)}</datalist>
              <small className="muted">{t('Catalog reasoning levels: {levels}', { levels: catalogModel.reasoningLevels.join(', ') })}</small>
            </>}</label>
          <label>Thinking 格式<input data-ui="input" value={form.thinkingFormat} onChange={event => update('thinkingFormat', event.target.value)} placeholder="内置目录默认"/></label>
        </div></fieldset>
      </div>}
      {tab === 'credential' && <div>
        <p>{t('Changing this credential affects every connection that uses it.')}</p>
        <p className="credential" role="status">{form.credentialRef ? <><span>{t('Current reference')}</span>
          <span>{credentialStatus?.exists || credentialStatus?.configured ? '✓ 已配置' :
            form.newConnection || form.credentialRef !== savedCredentialRef ? '○ 未核对引用状态' : '○ 尚未配置'}</span>
        </> : !form.newConnection && data.value.savedModels?.some(item => item.provider === form.provider &&
          item.model === form.model && item.credentialRequired === false &&
          form.baseURL === data.value.routes[form.provider]?.baseURL && form.api === data.value.routes[form.provider]?.api)
          ? '无需配置凭据' : '尚未填写凭据引用'}</p>
        {activePreset?.placeholderCredential && <p><button data-ui="text-link" disabled={!available || !!busy || confirming} onClick={() => setSecret(activePreset.placeholderCredential)}>填入本地占位凭据 local</button>，然后保存凭据。</p>}
        <div className="credential-form"><label>凭据引用<input data-ui="input" disabled={!available || !!busy || confirming} value={form.credentialRef} onChange={event => update('credentialRef', event.target.value)}/></label>
          <label>API Key<input data-ui="input" disabled={!available || !!busy || confirming} type="password" autoComplete="new-password" value={secret} onChange={event => setSecret(event.target.value)} placeholder="输入后保存"/></label>
          <Button variant="secondary" busy={busy === 'secret'} disabled={!available || !!busy || confirming || !secret || !form.credentialRef} onClick={saveSecret}>保存凭据</Button></div>
      </div>}
      <div className="row model-settings-actions">
        {connectionEdit ? <Button disabled={!currentConnection || !changesSharedConnection(data.value, form) || !available ||
          !!busy || confirming || reloadNeeded} onClick={inspectConnectionEdit}>核对并保存连接</Button> :
          <Button variant="secondary" busy={busy === 'save'} disabled={!canSave} onClick={() => save(false)}>{view.connection ? '保存连接' : '仅保存'}</Button>}
        {!connectionEdit && !view.connection && <Button busy={busy === 'save-select'} disabled={!canSave}
          onClick={() => save(true)}>保存并用于翻译</Button>}
        <Button variant="quiet" disabled={!!busy || confirming}
          onClick={() => go(connectionEdit || view.connection ? CONNECTIONS_PATH : LIST_PATH)}>取消</Button></div>
    </>}
  </div>
}
