import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { AppBoot, builtinProviders, ConfigEditor, Context, DshSchema as z, getBuiltinModels, LlmPiAi, LlmRuntime,
  PiAiCatalogError, resolvePiAiProfiles,
  LocalCredentialProvider, Service, SettingsForms } from '../dist/dsh.mjs'
import { isPublicErrorCode, KernelError } from './errors.mjs'
import { modelPresets } from './model-presets.mjs'
import { SettingsPages } from './settings-pages.mjs'
import { InterfaceLocale, LOCALE_NS } from './interface-locale.mjs'
import { ComponentsSettings } from './component-settings.mjs'
import { RuntimeSettings, RUNTIME_SETTINGS_NS } from './runtime-settings.mjs'
import { FIRST_RUN_NS, FirstRun } from './first-run.mjs'
import { TranslationEntrySettings, TRANSLATION_ENTRY_SETTINGS_NS } from './translation-entry-settings.mjs'
import { DEFAULT_TRANSLATION_TIMEOUT_MS as DEFAULT_TIMEOUT_MS, isTranslationTimeout } from './request-timeout.mjs'
import { Outputs } from './outputs.mjs'
import { Parse } from './parse.mjs'
import { SidecarFactory } from './sidecar-factory.mjs'
import { acquireHostProfile, ownsProfile, recoverProfile } from './plugin-profile.mjs'

const MODEL_NS = 'ivoraige-model'
const ROUTES_NS = 'llm-pi-ai'
const PROFILE_BUNDLE = 'ivoraige-model-settings'
const UNSET_PREVIEW = { connectionId: '', model: '' }
const CONNECTION_KEY = /^ivoraige-connection-([a-f0-9-]{36})--([A-Za-z0-9_-]+)$/

// DSH remains the sole owner of routes and credentials. New connection keys
// carry their provider family, even if the subsequent model save is interrupted.
function connectionFor(key) {
  const match = CONNECTION_KEY.exec(key)
  if (!match) return { id: key, provider: key, explicit: false }
  const provider = Buffer.from(match[2], 'base64url').toString('utf8')
  if (!provider || Buffer.from(provider).toString('base64url') !== match[2]) {
    return { id: key, provider: key, explicit: false }
  }
  return { id: key, provider, explicit: true }
}

function connectionKey(provider) {
  return 'ivoraige-connection-' + randomUUID() + '--' + Buffer.from(provider).toString('base64url')
}
// Offered route-level switches in the pinned DSH pi-ai compat gates. Its
// schemastery schema passes null members and undeclared keys to resolution.
const COMPAT_FIELDS = new Set([
  'supportsStore', 'supportsDeveloperRole', 'supportsReasoningEffort',
  'supportsUsageInStreaming', 'supportsFinishReason', 'maxTokensField',
  'requiresToolResultName', 'requiresAssistantAfterToolResult', 'requiresThinkingAsText',
  'requiresReasoningContentOnAssistantMessages', 'thinkingFormat', 'chatTemplateKwargs',
  'chatTemplateArgs', 'supportsThinkingTokenBudget', 'thinkingTokenBudgetField',
  'vllmPriority', 'supportsStrictMode', 'cacheControlFormat',
  'supportsLongCacheRetention', 'supportsMaxOutputTokens',
  'supportsEagerToolInputStreaming', 'supportsCacheControlOnTools',
  'supportsTemperature', 'forceAdaptiveThinking', 'allowEmptySignature',
  'supportsStrictTools',
])

function validateCompat(value) {
  if (value === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) return
  for (const [field, setting] of Object.entries(value)) {
    if (!COMPAT_FIELDS.has(field)) {
      throw new KernelError('INVALID_ARGUMENT', 'compat contains a nonconfigurable field')
    }
    if (setting == null) {
      throw new KernelError('INVALID_ARGUMENT', `compat.${field} must have a value`)
    }
  }
}

function settingsError(error) {
  if (error?.name === 'SettingsConflictError' && error.code === 'SETTINGS_CONFLICT') {
    return new KernelError('CONFLICT', 'Model settings changed',
      { expected: error.expected, actual: error.actual }, { cause: error })
  }
  if (error?.name === 'ValidationError') {
    return new KernelError('INVALID_ARGUMENT', 'Invalid model settings', {}, { cause: error })
  }
  return error
}

function validateReasoningEfforts(value) {
  if (value === undefined || value === null || value === false) return
  const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Object.keys(value).some(level => level !== 'off') ||
      Object.entries(value).some(([level, wire]) => !levels.includes(level) ||
        (wire === null ? level !== 'off' : typeof wire !== 'string' || !wire.length))) {
    throw new KernelError('INVALID_ARGUMENT', 'reasoningEfforts must declare a thinking level and valid wire values')
  }
}

async function mutateSettings(settings, namespace, changes, revision) {
  try { return await settings.mutate(namespace, changes, revision) }
  catch (error) { throw settingsError(error) }
}

// pi-ai's built-in adapters may resolve environment/OAuth credentials, and
// DSH also looks up provider-scoped stored auth even if apiKeyEnv is absent.
let catalogEndpoints
function destinationImpact(current, route, provider, storedProviderAuth = false) {
  if (current?.baseURL === route.baseURL) return null
  const known = (catalogEndpoints ??= new Map(builtinProviders().map(item => [item.id, item.baseUrl])))
  const catalog = getBuiltinModels(provider)
  if (!current && !known.has(provider) && !catalog.length && !storedProviderAuth) return null // First binding for a custom identity.
  const classify = value => {
    try {
      const url = new URL(value)
      if (url.protocol === 'https:' || url.protocol === 'http:') return { key: url.origin, origin: url.origin }
    } catch {}
    // Compare unknown destinations conservatively without reflecting the raw
    // URL, path, query, credentials, or other supplied value in the response.
    return { key: value == null ? 'implicit' : 'unknown:' + value, origin: null }
  }
  const origins = value => value?.baseURL !== undefined ? [classify(value.baseURL)] :
    (value?.models?.length ? value.models : catalog.length ? catalog : [{}]).map(item =>
      classify(catalog.find(model => model.id === item.id)?.baseUrl ?? known.get(provider)))
  const before = origins(current)
  const after = origins(route)
  const keys = entries => JSON.stringify([...new Set(entries.map(entry => entry.key))].sort())
  if (keys(before) === keys(after)) return null
  return { requiresConfirmation: true, origins: [...new Set(after.map(entry => entry.origin))] }
}

function assertCredentialDestinationChange(current, route, provider, input, storedProviderAuth = false) {
  if (!destinationImpact(current, route, provider, storedProviderAuth)) return
  if (input.allowCredentialDestinationChange !== true ||
      input.routesRevision === undefined || input.selectedRevision === undefined)
    throw new KernelError('PRECONDITION_FAILED', 'Confirm credential use at the changed endpoint before saving',
      { reason: 'credential-destination-changed' })
}

const nonempty = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new KernelError('INVALID_ARGUMENT', `${field} must be a nonempty string`)
  }
  return value.trim()
}

// A business selection is a normal DSH volatile Config. DSH owns its profile
// patch, revision checks, live update, and credential document.
export class ModelSettings extends Service {
  static inject = ['settings', 'credentials', 'ivoraige.settingsPages']
  static Config = z.object({
    provider: z.string().default('').volatile(),
    model: z.string().default('').volatile(),
    timeoutMs: z.number().min(1).default(DEFAULT_TIMEOUT_MS).volatile(),
    inheritTimeout: z.boolean().default(false).volatile(),
    previewDefault: z.object({ connectionId: z.string(), model: z.string() })
      .default(UNSET_PREVIEW).volatile(),
    savedModels: z.array(z.object({
      provider: z.string(), model: z.string(), timeoutMs: z.number().min(1),
      inheritTimeout: z.boolean().default(false),
    })).default([]).volatile(),
  })

  constructor(ctx, config) {
    super(ctx, 'ivoraige.modelSettings')
    this.config = config
    ctx.effect(() => ctx.get('ivoraige.settingsPages').register({ id: 'models', label: '模型', order: 10 }))
  }

  resolve() {
    const provider = this.config.provider.get()
    const model = this.config.model.get()
    if (!provider || !model) return null
    return { provider, model, ...(this.config.inheritTimeout.get() ? this.runtimeTimeout()
      : { timeoutMs: this.config.timeoutMs.get() }) }
  }

  resolveReference({ connectionId, model }) {
    const { providers } = this.referenceForms()
    if (!Object.hasOwn(providers, connectionId)) return null
    const entry = this.savedModels(providers).find(row => row.provider === connectionId && row.model === model)
    if (!entry) return null
    return { provider: entry.provider, model: entry.model, ...(entry.inheritTimeout ? this.runtimeTimeout()
      : { timeoutMs: entry.timeoutMs, timeoutSource: 'model' }) }
  }

  runtimeTimeout() {
    return this.ctx.get('ivoraige.runtimeSettings')?.resolveTimeout() ??
      { timeoutMs: DEFAULT_TIMEOUT_MS, timeoutSource: 'built-in' }
  }

  savedModels(providers = {}) {
    const configuredModels = this.config.savedModels.get()
    const saved = new Map()
    const add = (provider, model, timeoutMs, inheritTimeout = false) => {
      if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) return
      const key = JSON.stringify([provider, model])
      if (!saved.has(key)) saved.set(key, { provider, model, timeoutMs, ...(inheritTimeout ? { inheritTimeout: true } : {}) })
    }
    for (const entry of configuredModels) {
      add(entry.provider, entry.model, entry.timeoutMs, entry.inheritTimeout)
    }
    add(this.config.provider.get(), this.config.model.get(), this.config.timeoutMs.get(), this.config.inheritTimeout.get())
    for (const [provider, route] of Object.entries(providers)) {
      for (const entry of Array.isArray(route?.models) ? route.models : []) {
        add(provider, entry.id, DEFAULT_TIMEOUT_MS)
      }
      for (const id of Object.keys(route?.modelOverrides ?? {})) {
        add(provider, id, DEFAULT_TIMEOUT_MS)
      }
    }
    return [...saved.values()]
  }

  previewOptions(providers, savedModels) {
    return savedModels.flatMap(({ provider, model }) => {
      if (!Object.hasOwn(providers, provider)) return []
      const declared = providers[provider]?.models
      const models = Array.isArray(declared) && declared.length ? declared : getBuiltinModels(provider)
      return models.some(item => item.id === model) ? [{ connectionId: provider, model }] : []
    })
  }

  async updatePreview({ reference, selectedRevision, routesRevision }) {
    const forms = this.ctx.settings.describe({ redactSecrets: true })
    const routes = forms.find(row => row.ns === ROUTES_NS)
    const model = forms.find(row => row.ns === MODEL_NS)
    if (!routes || !model) throw new KernelError('COMPONENT_MISSING', 'DSH model settings forms are unavailable')
    if (reference !== null) {
      if (routesRevision !== undefined && routes.revision !== routesRevision) {
        throw new KernelError('CONFLICT', 'Model connections changed',
          { expected: routesRevision, actual: routes.revision })
      }
      const providers = routes.value?.providers ?? {}
      if (!this.previewOptions(providers, this.savedModels(providers)).some(item =>
        item.connectionId === reference.connectionId && item.model === reference.model)) {
        throw new KernelError('PRECONDITION_FAILED', 'The saved preview model or its connection is unavailable')
      }
    }
    await mutateSettings(this.ctx.settings, MODEL_NS,
      [{ op: 'set', path: ['previewDefault'], value: reference ?? UNSET_PREVIEW }], selectedRevision)
    return this.get()
  }

  async get() {
    const descriptors = this.ctx.settings.describe({ redactSecrets: true })
    const routeForm = descriptors.find(row => row.ns === ROUTES_NS)
    const modelForm = descriptors.find(row => row.ns === MODEL_NS)
    if (!routeForm || !modelForm) throw new KernelError('COMPONENT_MISSING', 'DSH model settings forms are unavailable')
    const providers = routeForm.value?.providers ?? {}
    const selected = this.resolve()
    const savedModels = this.savedModels(providers)
    const previewOptions = this.previewOptions(providers, savedModels)
    const storedPreview = this.config.previewDefault.get()
    const reference = storedPreview?.connectionId && storedPreview?.model ? storedPreview : null
    const previewReason = reference && !previewOptions.some(item =>
      item.connectionId === reference.connectionId && item.model === reference.model)
      ? Object.hasOwn(providers, reference.connectionId) ? 'model-missing' : 'connection-missing'
      : null
    const credentials = {}
    for (const [provider, route] of Object.entries(providers)) {
      if (route && typeof route.apiKeyEnv === 'string') {
        credentials[provider] = await this.ctx.credentials.describe(route.apiKeyEnv)
      }
    }
    return {
      selected,
      savedModels: savedModels.map(item => this.publicRequest(item.provider, item.model)
        ? { ...item, credentialRequired: false } : item),
      runtimeTimeout: this.runtimeTimeout(),
      previewDefault: reference ? { ...reference, unavailableReason: previewReason } : null,
      previewOptions,
      presets: structuredClone(modelPresets),
      publicPresets: this.ctx.get('ivoraige.publicModels')?.list() ?? [],
      routes: providers,
      connections: Object.keys(providers).map(connectionFor),
      credentials,
      revisions: { routes: routeForm.revision, selected: modelForm.revision },
    }
  }

  connection(id) { return connectionFor(id) }

  publicRequest(id, model) {
    return this.ctx.get('ivoraige.publicModels')?.match(id, model)?.request
  }

  referenceForms() {
    const forms = this.ctx.settings.describe({ redactSecrets: true })
    const routeForm = forms.find(row => row.ns === ROUTES_NS)
    const modelForm = forms.find(row => row.ns === MODEL_NS)
    if (!routeForm || !modelForm) throw new KernelError('COMPONENT_MISSING', 'DSH model settings forms are unavailable')
    return { routeForm, modelForm, providers: routeForm.value?.providers ?? {} }
  }

  async providerAuthRetained(provider) {
    // DSH's pi-ai credential records are keyed by provider identity. Read
    // existence only: a removed route may still own an earlier auth record.
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(provider)) return false
    const info = await this.ctx.credentials.describeRecord?.('llm-pi-ai/' + provider)
    return info?.configured === true
  }

  async referenceImpact({ connectionId, model, candidateBaseURL }, { routeForm, modelForm, providers } = this.referenceForms()) {
    const route = Object.hasOwn(providers, connectionId) ? providers[connectionId] : undefined
    const models = this.savedModels(providers).filter(row => row.provider === connectionId &&
      (model === undefined || row.model === model)).map(row => row.model)
    const matches = (provider, id) => provider === connectionId && (model === undefined || model === id)
    const selected = this.resolve()
    const preview = this.config.previewDefault.get()
    const usesSelected = !!selected && matches(selected.provider, selected.model)
    const usesPreview = !!preview?.model && matches(preview.connectionId, preview.model)
    const records = this.ctx.get('ivoraige.records')
    const translations = (records?.listTasks() ?? []).filter(task => task.kind === 'translate')
    const references = new Map(translations.map(task => [task.id, task.modelAdmission ?? task.promptSelection]))
    const tasks = []
    for (const task of translations) {
      // A batch may pin several models. Count it once for each impact query.
      for (const id of new Set(task.retrySources ?? [task.id])) {
        const ref = references.get(id)
        if (!ref || !matches(ref.provider, ref.model)) continue
        tasks.push({ id: task.id, model: ref.model, state: task.state })
        break
      }
    }
    const taskCount = tasks.length
    const resumableCount = tasks.filter(task => ['queued', 'running', 'paused', 'failed'].includes(task.state)).length
    const blockers = []
    if (model === undefined ? !route : !models.length) blockers.push('not-configured')
    if (usesSelected) blockers.push('formal-default')
    // Older clients may still store this metadata. Current previews follow the
    // editor's formal model, so the retired reference does not pin a model/route.
    const inheritedRoute = routeForm.base?.providers?.[connectionId]
    const destination = candidateBaseURL === undefined ? null : destinationImpact(route,
      { ...route, baseURL: candidateBaseURL === null ? inheritedRoute?.baseURL : nonempty(candidateBaseURL, 'baseURL') },
      connectionId, !route && await this.providerAuthRetained(connectionId))
    if ((model === undefined && inheritedRoute) || (model !== undefined &&
        (inheritedRoute?.models?.some(item => item.id === model) ||
        Object.hasOwn(inheritedRoute?.modelOverrides ?? {}, model)))) blockers.push('inherited')
    if (model !== undefined && route?.models?.length === 1 &&
        route.models[0].id === model) blockers.push('last-declared-model')
    return {
      connectionId, ...(model === undefined ? {} : { model }), models,
      formalModel: usesSelected ? selected.model : null, previewModel: usesPreview ? preview.model : null,
      taskCount, resumableCount,
      tasks: tasks.slice(0, 25),
      taskReferencesAvailable: !!records, blockers, ...(candidateBaseURL === undefined ? {} : { destination }),
      revisions: { routes: routeForm.revision, selected: modelForm.revision },
    }
  }

  assertReferenceRevisions({ routesRevision, selectedRevision }, forms) {
    for (const [form, expected] of [[forms.routeForm, routesRevision], [forms.modelForm, selectedRevision]]) {
      if (form.revision !== expected) throw new KernelError('CONFLICT', form.ns + ' settings changed',
        { expected, actual: form.revision })
    }
  }

  async clearSelection({ selectedRevision }) {
    const { modelForm } = this.referenceForms()
    if (modelForm.revision !== selectedRevision) throw new KernelError('CONFLICT', 'Model settings changed',
      { expected: selectedRevision, actual: modelForm.revision })
    await mutateSettings(this.ctx.settings, MODEL_NS, [
      { op: 'set', path: ['provider'], value: '' }, { op: 'set', path: ['model'], value: '' },
    ], selectedRevision)
    return this.get()
  }

  async updateConnection(input) {
    const { connectionId, routesRevision } = input
    const forms = this.referenceForms()
    this.assertReferenceRevisions(input, forms)
    const providers = this.ctx.settings.describe().find(row => row.ns === ROUTES_NS)?.value?.providers ?? {}
    if (!Object.hasOwn(providers, connectionId))
      throw new KernelError('NOT_FOUND', 'Connection is not configured')
    validateCompat(input.compat)
    const route = structuredClone(providers[connectionId])
    const changed = []
    for (const [field, key] of [['api', 'api'], ['baseURL', 'baseURL'],
      ['credentialRef', 'apiKeyEnv'], ['reasoning', 'reasoning'], ['compat', 'compat']]) {
      const value = input[field]
      if (value === undefined) continue
      if (value === null) {
        delete route[key]
        changed.push({ op: 'unset', path: ['providers', connectionId, key] })
        // DSH unset restores an inherited field if it exists. Validate the
        // effective route that will result rather than a fictional blank value.
        const inherited = forms.routeForm.base?.providers?.[connectionId]?.[key]
        if (inherited !== undefined) route[key] = inherited
      } else {
        route[key] = key === 'compat' ? structuredClone(value) : nonempty(value, field)
        changed.push({ op: 'set', path: ['providers', connectionId, key], value: route[key] })
      }
    }
    assertCredentialDestinationChange(providers[connectionId], route, connectionId, input)
    try {
      const config = LlmPiAi.Config({ providers: { [connectionId]: route } })
      resolvePiAiProfiles(config.providers.get())
    } catch (error) {
      if (error instanceof PiAiCatalogError)
        throw new KernelError('INVALID_ARGUMENT', 'Invalid model route', {}, { cause: error })
      throw settingsError(error)
    }
    if (changed.length) await mutateSettings(this.ctx.settings, ROUTES_NS, changed, routesRevision)
    return this.get()
  }

  async removeReference(input) {
    const { connectionId, model, selectedRevision, routesRevision } = input
    const forms = this.referenceForms()
    this.assertReferenceRevisions(input, forms)
    const impact = await this.referenceImpact(input, forms)
    if (impact.blockers.length) throw new KernelError('PRECONDITION_FAILED',
      'The model or connection cannot be removed until its current references are repaired', { blockers: impact.blockers })
    const current = forms.providers[connectionId]
    let routeChange
    const path = ['providers', connectionId]
    if (model === undefined) routeChange = { op: 'unset', path }
    else if (current?.models?.some(row => row.id === model) ||
        Object.hasOwn(current?.modelOverrides ?? {}, model)) {
      // Do not re-serialize any redacted route fields. Use path mutations on the
      // affected registry entry only. Catalog models remain in the DSH catalog.
      const idx = current.models?.findIndex(row => row.id === model) ?? -1
      routeChange = idx >= 0 ? { op: 'unset', path: [...path, 'models', idx] } :
        { op: 'unset', path: [...path, 'modelOverrides', model] }
    }
    const oldSaved = this.config.savedModels.get()
    const kept = oldSaved.filter(row => row.provider !== connectionId ||
      (model !== undefined && row.model !== model))
    const changedSaved = kept.length !== oldSaved.length
    const settings = this.ctx.settings
    // The current formal reference has already been checked. A retired preview
    // reference can become unavailable. If the second write fails, the route still owns its
    // declarations, so those models remain discoverable rather than dangling.
    if (changedSaved) await mutateSettings(settings, MODEL_NS,
      [{ op: 'set', path: ['savedModels'], value: kept }], selectedRevision)
    if (routeChange) {
      try { await mutateSettings(settings, ROUTES_NS, [routeChange], routesRevision) }
      catch (error) {
        if (!changedSaved) throw error
        const mapped = settingsError(error)
        throw new KernelError(mapped.code === 'CONFLICT' ? 'CONFLICT' : 'UPSTREAM_FAILURE',
          'Saved model metadata was updated, but the route removal did not finish; reload settings before retrying',
          { partialSave: { persisted: 'selected', failed: 'routes' } }, { cause: error })
      }
    }
    return this.get()
  }

  // Route options use DSH's pi-ai schema. A route may be an installed provider
  // with catalog defaults, or a fully declared OpenAI-compatible endpoint.
  async update(input = {}) {
    let { provider, model, api, baseURL, credentialRef, contextWindow, maxTokens,
      reasoning, compat, reasoningEfforts, timeoutMs, select = true, selectOnly = false,
      routesRevision, selectedRevision, newConnection = false } = input
    provider = nonempty(provider, 'provider')
    if (typeof newConnection !== 'boolean') throw new KernelError('INVALID_ARGUMENT', 'newConnection must be a boolean')
    model = nonempty(model, 'model')
    if (routesRevision !== undefined && (!Number.isSafeInteger(routesRevision) || routesRevision < 0)) {
      throw new KernelError('INVALID_ARGUMENT', 'routesRevision must be a nonnegative integer')
    }
    if (selectedRevision !== undefined && (!Number.isSafeInteger(selectedRevision) || selectedRevision < 0)) {
      throw new KernelError('INVALID_ARGUMENT', 'selectedRevision must be a nonnegative integer')
    }
    if (timeoutMs !== undefined && timeoutMs !== null && !isTranslationTimeout(timeoutMs)) {
      throw new KernelError('INVALID_ARGUMENT', 'timeoutMs is outside the runtime timer range')
    }
    if (typeof select !== 'boolean' || typeof selectOnly !== 'boolean') {
      throw new KernelError('INVALID_ARGUMENT', 'select and selectOnly must be booleans')
    }
    validateCompat(compat)
    validateReasoningEfforts(reasoningEfforts)
    if (selectOnly && Object.keys(input).some(field => ![
      'provider', 'model', 'selectOnly', 'routesRevision', 'selectedRevision',
    ].includes(field))) {
      throw new KernelError('INVALID_ARGUMENT', 'selectOnly accepts only a saved provider and model')
    }
    const forms = this.ctx.settings.describe()
    if (!forms.some(row => row.ns === ROUTES_NS) || !forms.some(row => row.ns === MODEL_NS)) {
      throw new KernelError('COMPONENT_MISSING', 'DSH model settings forms are unavailable')
    }
    for (const [ns, expected] of [[ROUTES_NS, routesRevision], [MODEL_NS, selectedRevision]]) {
      if (expected === undefined) continue
      const actual = forms.find(row => row.ns === ns)?.revision
      if (actual !== expected) {
        throw new KernelError('CONFLICT', `${ns} settings changed`, { expected, actual })
      }
    }
    const providers = forms.find(row => row.ns === ROUTES_NS)?.value?.providers ?? {}
    if (newConnection) {
      // Do not clone an existing connection (notably its credential) to a new endpoint.
      if (routesRevision === undefined || selectedRevision === undefined) {
        throw new KernelError('INVALID_ARGUMENT', 'Creating a connection requires current settings revisions')
      }
      api = nonempty(api, 'api')
      baseURL = nonempty(baseURL, 'baseURL')
      provider = connectionKey(provider)
    } else if (!Object.hasOwn(providers, provider) && connectionFor(provider).explicit) {
      throw new KernelError('INVALID_ARGUMENT', 'Connection is not configured')
    }
    const currentRoute = Object.hasOwn(providers, provider) ? providers[provider] : undefined
    const savedModels = this.savedModels(providers)
    const savedIndex = savedModels.findIndex(entry => entry.provider === provider && entry.model === model)
    if (selectOnly && savedIndex < 0) {
      throw new KernelError('INVALID_ARGUMENT', 'model configuration is not saved')
    }
    if (selectOnly) {
      const saved = savedModels[savedIndex]
      await mutateSettings(this.ctx.settings, MODEL_NS, [
        { op: 'set', path: ['provider'], value: provider },
        { op: 'set', path: ['model'], value: model },
        { op: 'set', path: ['timeoutMs'], value: saved.timeoutMs },
        { op: 'set', path: ['inheritTimeout'], value: saved.inheritTimeout === true },
      ], selectedRevision)
      return this.get()
    }
    const route = currentRoute ? structuredClone(currentRoute) : {}
    const existingModels = Array.isArray(route.models) ? route.models : []
    const existingModel = existingModels.find(entry => entry.id === model)
    const catalogModels = getBuiltinModels(provider)
    const builtin = catalogModels.some(entry => entry.id === model)
    const hasCapacity = contextWindow !== undefined || maxTokens !== undefined
    const clearCapacity = contextWindow === null && maxTokens === null
    if (hasCapacity && !clearCapacity && (!Number.isSafeInteger(contextWindow) || contextWindow <= 0 ||
        !Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
      throw new KernelError('INVALID_ARGUMENT',
        'contextWindow and maxTokens must both be positive integers or both null')
    }
    if (catalogModels.length && !existingModels.length && !builtin) {
      throw new KernelError('INVALID_ARGUMENT',
        'model is absent from the installed catalog; use a distinct custom provider with api, baseURL, contextWindow and maxTokens')
    }
    if ((!catalogModels.length || existingModels.length) && !existingModel && !hasCapacity) {
      throw new KernelError('INVALID_ARGUMENT',
        'new custom models require contextWindow and maxTokens')
    }
    if (clearCapacity && (existingModels.length || !builtin)) {
      throw new KernelError('INVALID_ARGUMENT',
        'capacity can only be cleared for an installed catalog model using catalog defaults')
    }
    for (const [field, value, target] of [
      ['api', api, 'api'], ['baseURL', baseURL, 'baseURL'],
      ['credentialRef', credentialRef, 'apiKeyEnv'], ['reasoning', reasoning, 'reasoning'],
    ]) {
      if (value === null) delete route[target]
      else if (value !== undefined) route[target] = nonempty(value, field)
    }
    const inheritedBaseURL = forms.find(row => row.ns === ROUTES_NS)?.base?.providers?.[provider]?.baseURL
    assertCredentialDestinationChange(currentRoute,
      { ...route, baseURL: route.baseURL ?? inheritedBaseURL }, provider, input,
      !currentRoute && !newConnection && await this.providerAuthRetained(provider))
    if (compat === null) delete route.compat
    else if (compat !== undefined) route.compat = structuredClone(compat)
    if (existingModels.length || !catalogModels.length) {
      if (hasCapacity) {
        const declared = { ...existingModel, id: model, contextWindow, maxTokens }
        if (reasoningEfforts === null) delete declared.reasoningEfforts
        else if (reasoningEfforts !== undefined) declared.reasoningEfforts = structuredClone(reasoningEfforts)
        route.models = [...existingModels.filter(entry => entry.id !== model), declared]
      } else if (reasoningEfforts !== undefined) {
        route.models = existingModels.map(entry => {
          if (entry.id !== model) return entry
          const updated = { ...entry }
          if (reasoningEfforts === null) delete updated.reasoningEfforts
          else updated.reasoningEfforts = structuredClone(reasoningEfforts)
          return updated
        })
      }
    } else if (hasCapacity || reasoningEfforts !== undefined) {
      const override = { ...route.modelOverrides?.[model] }
      if (clearCapacity) {
        delete override.contextWindow
        delete override.maxTokens
      } else if (hasCapacity) {
        override.contextWindow = contextWindow
        override.maxTokens = maxTokens
      }
      if (reasoningEfforts === null) delete override.reasoningEfforts
      else if (reasoningEfforts !== undefined) override.reasoningEfforts = structuredClone(reasoningEfforts)
      // DSH materializes empty schema defaults when describing an override.
      if (Array.isArray(override.input) && !override.input.length) delete override.input
      if (override.compat && Object.values(override.compat).every(value =>
        value && typeof value === 'object' && !Object.keys(value).length)) delete override.compat
      if (Object.keys(override).length) {
        route.modelOverrides = { ...route.modelOverrides, [model]: override }
      } else {
        delete route.modelOverrides?.[model]
      }
    }
    let routePersisted = false
    if (!currentRoute || api !== undefined || baseURL !== undefined || credentialRef !== undefined ||
        contextWindow !== undefined || maxTokens !== undefined || reasoning !== undefined ||
        compat !== undefined || reasoningEfforts !== undefined) {
      // Run both the pinned schema and catalog resolver before either settings
      // writer persists. Catalog errors are deterministic route input faults.
      try {
        const config = LlmPiAi.Config({ providers: { [provider]: route } })
        resolvePiAiProfiles(config.providers.get())
      } catch (error) {
        if (error instanceof PiAiCatalogError) {
          throw new KernelError('INVALID_ARGUMENT', 'Invalid model route', {}, { cause: error })
        }
        throw settingsError(error)
      }
      await mutateSettings(this.ctx.settings, ROUTES_NS,
        [{ op: 'set', path: ['providers', provider], value: route }], routesRevision)
      routePersisted = true
    }
    const existing = savedModels[savedIndex]
    const inheritTimeout = timeoutMs === null ||
      (timeoutMs === undefined && (!existing || existing.inheritTimeout === true))
    // Keep the prior numeric field as a legacy-reader fallback, not as the live
    // value of an inheriting model. Omitting timeout keeps an existing mode.
    const storedTimeout = timeoutMs ?? existing?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const nextSaved = savedModels.filter(entry => entry.provider !== provider || entry.model !== model)
    nextSaved.push({ provider, model, timeoutMs: storedTimeout, ...(inheritTimeout ? { inheritTimeout: true } : {}) })
    try {
      await mutateSettings(this.ctx.settings, MODEL_NS, [
        { op: 'set', path: ['savedModels'], value: nextSaved },
        ...(select ? [
          { op: 'set', path: ['provider'], value: provider },
          { op: 'set', path: ['model'], value: model },
          { op: 'set', path: ['timeoutMs'], value: storedTimeout },
          { op: 'set', path: ['inheritTimeout'], value: inheritTimeout },
        ] : []),
      ], selectedRevision)
    } catch (error) {
      if (!routePersisted) throw settingsError(error)
      let revision = null
      try { revision = this.ctx.settings.describe().find(row => row.ns === ROUTES_NS)?.revision ?? null } catch {}
      const mapped = settingsError(error)
      const conflict = mapped instanceof KernelError && mapped.code === 'CONFLICT' ?
        { expected: mapped.details?.expected, actual: mapped.details?.actual } : {}
      // The first write is durable: a later validation failure is a partial
      // upstream failure, not an invalid request that left settings untouched.
      throw new KernelError(mapped instanceof KernelError && isPublicErrorCode(mapped.code) &&
        mapped.code !== 'INVALID_ARGUMENT' ? mapped.code : 'UPSTREAM_FAILURE',
        'Provider route was saved, but the model list and any requested selection were not; reload settings before retrying',
        { ...conflict, partialSave: {
          persisted: 'routes', failed: 'selected', revisions: { routes: revision },
          ...(newConnection ? { connectionId: provider } : {}),
        } }, { cause: error })
    }
    const result = await this.get()
    return newConnection ? { ...result, createdConnectionId: provider } : result
  }

  async setCredential({ ref, value, expectedConnection } = {}) {
    ref = nonempty(ref, 'ref')
    value = nonempty(value, 'value')
    // Guided setup fills an empty credential only for the connection the
    // user reviewed. changeModel holds the same lock as route edits.
    if (expectedConnection) {
      const { connectionId, model, routesRevision } = expectedConnection
      const { routeForm, providers } = this.referenceForms()
      const route = providers[connectionId]
      if (routeForm.revision !== routesRevision || route?.apiKeyEnv !== ref ||
          !route.models?.some(entry => entry.id === model) ||
          Object.values(providers).some(other => other !== route && other?.apiKeyEnv === ref) ||
          (await this.ctx.credentials.describe(ref)).configured !== false)
        throw new KernelError('CONFLICT', 'Connection changed. Check the saved service before entering a key.')
    }
    try { await this.ctx.credentials.set(ref, value) }
    catch (error) { throw settingsError(error) }
    this.ctx.emit('ivoraige/settings-changed', { namespace: 'credentials' })
    return this.ctx.credentials.describe(ref)
  }
}

// Profile scaffolding is a static DSH composition. User edits go exclusively
// through DSH config-editor/settings and credentials-local after boot.
export async function ensureProfile(directory) {
  const profileDir = resolve(directory)
  const bundleDir = join(profileDir, 'node_modules', PROFILE_BUNDLE)
  const manifestPath = join(profileDir, 'package.json')
  if (!existsSync(manifestPath)) AppBoot.initProfile(profileDir, [PROFILE_BUNDLE])
  await mkdir(bundleDir, { recursive: true })
  const bundleManifest = join(bundleDir, 'package.json')
  if (!existsSync(bundleManifest)) await writeFile(bundleManifest, JSON.stringify({
    name: PROFILE_BUNDLE, version: '0.1.0', dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }) + '\n')
  const bundlePatch = join(bundleDir, 'cordis.patch.yml')
  if (!existsSync(bundlePatch)) await writeFile(bundlePatch, JSON.stringify([{ insert: [
    { id: 'credentials', name: 'cordis:credentials', config: { path: join(profileDir, '.credentials.yaml'), watch: false } },
    { id: 'llm', name: 'cordis:llm' },
    { id: ROUTES_NS, name: 'cordis:piAi', config: { providers: {} } },
    { id: 'config-editor', name: 'cordis:editor' },
    { id: 'settings', name: 'cordis:settings' },
    { id: 'settings-pages', name: 'cordis:settingsPages' },
    { id: MODEL_NS, name: 'cordis:modelSettings' },
  ] }]) + '\n')
  else {
    // Profiles created before settings pages already have this managed bundle.
    const patch = JSON.parse(await readFile(bundlePatch, 'utf8'))
    if (!patch.some(step => step.insert?.some(item => item.id === 'settings-pages'))) {
      const models = patch.find(step => step.insert?.some(item => item.id === MODEL_NS))?.insert
      if (!models) throw new Error('DSH model settings profile bundle is missing its model service')
      models.splice(models.findIndex(item => item.id === MODEL_NS), 0,
        { id: 'settings-pages', name: 'cordis:settingsPages' })
      await writeFile(bundlePatch, JSON.stringify(patch) + '\n')
    }
  }
  const configPath = join(profileDir, 'cordis.yml')
  // Additive managed-profile entry; existing model and credential settings stay intact.
  const componentPatch = JSON.parse(await readFile(bundlePatch, 'utf8'))
  if (!componentPatch.some(step => step.insert?.some(item => item.id === 'ivoraige-components'))) {
    componentPatch.push({ insert: [{ id: 'ivoraige-components', name: 'cordis:componentsSettings' }] })
    await writeFile(bundlePatch, JSON.stringify(componentPatch) + '\n')
  }
  if (!componentPatch.some(step => step.insert?.some(item => item.id === RUNTIME_SETTINGS_NS))) {
    componentPatch.push({ insert: [{ id: RUNTIME_SETTINGS_NS, name: 'cordis:runtimeSettings' }] })
    await writeFile(bundlePatch, JSON.stringify(componentPatch) + '\n')
  }
  if (!componentPatch.some(step => step.insert?.some(item => item.id === TRANSLATION_ENTRY_SETTINGS_NS))) {
    componentPatch.push({ insert: [{ id: TRANSLATION_ENTRY_SETTINGS_NS, name: 'cordis:translationEntrySettings' }] })
    await writeFile(bundlePatch, JSON.stringify(componentPatch) + '\n')
  }
  if (!componentPatch.some(step => step.insert?.some(item => item.id === LOCALE_NS))) {
    componentPatch.push({ insert: [{ id: LOCALE_NS, name: 'cordis:interfaceLocale' }] })
    await writeFile(bundlePatch, JSON.stringify(componentPatch) + '\n')
  }
  if (!componentPatch.some(step => step.insert?.some(item => item.id === FIRST_RUN_NS))) {
    componentPatch.push({ insert: [{ id: FIRST_RUN_NS, name: 'cordis:firstRun' }] })
    await writeFile(bundlePatch, JSON.stringify(componentPatch) + '\n')
  }
  if (!existsSync(configPath)) await writeFile(configPath, '[]\n')
  return { profileDir, configPath, patchPath: join(profileDir, 'cordis.patch.yml') }
}

export async function bootModelSettings({ directory, storePath, profileLease } = {}) {
  directory = nonempty(directory, 'directory')
  const ownLease = !ownsProfile(profileLease, directory)
  const lease = ownLease ? await acquireHostProfile(directory, ensureProfile) : profileLease
  directory = lease.directory
  try {
    if (!ownLease) { await lease.reacquireProbe(); await recoverProfile(directory) }
    const result = await bootProfile({ directory, storePath, prepared: ownLease })
    if (ownLease) result.ctx.effect(() => () => lease.release())
    return result
  } catch (error) {
    if (ownLease) lease.release()
    throw error
  }
}

// Internal startup primitive for the isolated installation probe; caller owns the profile lease.
export async function bootProfile({ directory, storePath, prepared = false } = {}) {
  directory = nonempty(directory, 'directory')
  const { profileDir, configPath, patchPath } = prepared ? { profileDir: directory, configPath: join(directory, 'cordis.yml'), patchPath: join(directory, 'cordis.patch.yml') } : await ensureProfile(directory)
  const profile = {
    name: 'ivoraige', startedBundles: [PROFILE_BUNDLE], dir: profileDir, patchPath,
    installAnchor: join(profileDir, 'package.json'), cwd: profileDir, home: join(profileDir, '.home'),
    overlays: [], telemetryDisabledEnv: undefined,
  }
  const ctx = await AppBoot.boot('dsh', configPath, AppBoot.readProfilePatches('dsh', profile), async root => {
    root.provide('profileContext', profile)
    if (storePath) root.provide('ivoraige.storePath', storePath)
    Object.assign(root.loader.builtins, {
      credentials: LocalCredentialProvider, llm: LlmRuntime, piAi: LlmPiAi,
      editor: ConfigEditor, settings: SettingsForms, settingsPages: SettingsPages, modelSettings: ModelSettings,
      componentsSettings: ComponentsSettings, runtimeSettings: RuntimeSettings, translationEntrySettings: TranslationEntrySettings,
      interfaceLocale: InterfaceLocale, firstRun: FirstRun,
    })
    // User-selected source packages in the DSH profile may inject the source
    // catalog. Provide it before AppBoot audits the profile entry tree.
    await root.plugin(Outputs)
    await root.plugin(Parse)
    await root.plugin(SidecarFactory)
  })
  const settings = ctx.get('ivoraige.modelSettings')
  if (!settings) {
    await ctx.fiber.dispose()
    throw new Error('DSH model settings did not activate')
  }
  return { ctx, settings, dispose: () => ctx.fiber.dispose() }
}
