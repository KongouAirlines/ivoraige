// SPDX-License-Identifier: MIT
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { attachHost } from './host-client.mjs'
import { directText, readDirectText } from './direct-text.mjs'
import { translationLanguages } from './translation-languages.mjs'
import { installedWindowsApp } from './windows-installation.mjs'
import { activeService, markSetup, readSetup, saveSetup, setupSamples, setupServices } from './setup-service.mjs'

// A short-lived settings client. The tray's idle observer neither starts
// this process nor imports model settings. Only display data crosses back.
const englishNames = new Intl.DisplayNames('en', { type: 'language' })
const languageChoices = translationLanguages.map(([code, name]) => [code, name, englishNames.of(code)])

function view(snapshot, generation) {
  const { settings, locale, languages, progress } = snapshot
  const active = activeService(settings)
  const pair = [languages.source, languages.target]
  return {
    version: [generation, settings.revisions.routes, settings.revisions.selected, locale, ...pair],
    locale, languages, languageChoices, progress: progress.tray,
    selection: active?.label ?? '', missing: Boolean(settings.selected && !active?.available),
    sample: active?.available ? setupSamples[languages.source] : '',
    services: setupServices(settings).filter(s => s.available || s.kind === 'repair').map(({ key, kind, label, preset, ref }) => ({
      key, kind, label, model: ref?.model ?? preset?.defaults?.model ?? '', local: Boolean(preset?.placeholderCredential),
      ...(kind === 'repair' ? { shortLabel: preset.label + ' · ' + ref.connectionId.replace(/^ivoraige-connection-/, '').slice(0, 8) } : {}),
    })),
  }
}

async function trial(run, notify) {
  let task
  const onTask = info => {
    if (!info.taskId || info.taskId === task?.taskId) return
    task = { kind: info.kind, taskId: info.taskId }
    if (info.unconfirmed) task.unconfirmed = true
    else notify?.(task, 'admitted')
  }
  try {
    const result = await run(onTask, request => notify?.(request, 'submitting'))
    if (!result.translated) return { status: 'unchanged' }
    return { status: 'translated', translation: result.text }
  } catch {
    return { status: 'translation-failed', ...task }
  }
}

export async function traySetup(dataDir, input, { signal, notify } = {}) {
  const app = await attachHost({ store: join(dataDir, 'store.sqlite'), signal })
  const invoke = (id, params) => app.operations.invoke(id, params, { signal })
  const render = snapshot => view(snapshot, app.generation)
  try {
    if (app.attached.state.lifetime !== 'resident' || app.attached.state.state !== 'ready') return { status: 'unknown' }
    // Reading an admitted result does not depend on the current model or
    // the generation that originally accepted it. It never runs a sample.
    if (input.action === 'result') {
      if (typeof input.taskId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,255}$/i.test(input.taskId))
        return { status: 'invalid' }
      return await trial(onTask => readDirectText(invoke, { taskId: input.taskId, signal, onTask }), notify)
    }
    const snapshot = await readSetup(invoke)
    const current = render(snapshot)
    if (input.action === 'load') return { status: 'ready', view: current }
    if (JSON.stringify(current.version) !== JSON.stringify(input.version)) return { status: 'changed', view: current }
    // The resident could have taken time to answer. Recheck only at the
    // mutation boundary, before committing settings or admitting a sample.
    if (process.env.IVORAIGE_INSTALL_STATE !== undefined) {
      const installed = await installedWindowsApp(undefined, { fresh: true }).catch(() => null)
      if (!installed?.tray || installed.desktop || installed.entries.web || installed.revision !== input.revision)
        return { status: 'installation-changed' }
    }
    if (input.action === 'skip') {
      await markSetup(invoke, 'tray', 'skipped')
      return { status: 'skipped' }
    }
    if (input.action === 'save' && input.confirmed === true) {
      const { locale, languages, service } = input
      if (![null, 'zh', 'en', snapshot.locale].includes(locale) || !languages ||
          ![languages.source, languages.target].every(code => Object.hasOwn(setupSamples, code)) ||
          languages.source === languages.target) return { status: 'invalid', view: current }
      const writes = []
      let connectionId
      try {
        const saved = await saveSetup(invoke, snapshot, { locale, languages, service }, 'tray', (field, id) => {
          writes.push(field)
          if (field === 'connection') connectionId = id
        })
        return { status: 'saved', view: render(saved) }
      } catch (error) {
        if (error.details?.partialSave && !writes.includes('connection')) writes.push('connection')
        const status = error.details?.reason === 'setup-stale' ? 'changed' : 'failed'
        const latest = await readSetup(invoke).catch(() => null)
        const view = latest && render(latest)
        const repair = latest && setupServices(latest.settings).find(row => row.kind === 'repair' &&
          (row.ref.connectionId === connectionId || row.key === service?.key ||
            (error.details?.reason === 'setup-repair-required' && service.key === 'provider/' + row.preset.id &&
              service.model === row.ref.model)))
        const repairName = repair && view.services.find(row => row.key === repair.key)?.shortLabel
        return { status, view, writes, ...(repairName ? { repairName } : {}) }
      }
    }
    if (input.action === 'sample' && input.confirmed === true && current.sample) {
      return await trial((onTask, onSubmitting) => directText(invoke, { text: current.sample, ...current.languages, origin: 'manual',
        modelRef: activeService(snapshot.settings).ref, routesRevision: snapshot.settings.revisions.routes,
        signal, onTask, onSubmitting }), notify)
    }
    return { status: 'invalid' }
  } finally { await app.dispose() }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let result = { status: 'unknown' }
  try {
    const chunks = []
    let bytes = 0
    for await (const chunk of process.stdin) {
      bytes += chunk.length
      if (bytes > 65536) throw new Error('Too large')
      chunks.push(chunk)
    }
    const input = JSON.parse(Buffer.concat(chunks).toString())
    const notify = input.reportTask === true
      ? (task, status) => process.stdout.write(JSON.stringify({ status, ...task }) + '\n') : undefined
    result = await traySetup(process.argv[2], input, { notify })
  } catch { /* Never return upstream details, request bodies or credentials over the pipe. */ }
  process.stdout.write(JSON.stringify(result))
}
