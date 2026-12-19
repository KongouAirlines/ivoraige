// SPDX-License-Identifier: MIT
import { createInterface } from 'node:readline/promises'
import { PassThrough, Writable } from 'node:stream'
import { changeDefaultLanguage, translationLanguages } from './translation-languages.mjs'
import { activeService, markSetup, readSetup, saveSetup, setupModel, setupSamples, setupServices } from './setup-service.mjs'
import { printText } from './cli-text.mjs'

const plain = value => String(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ')
const same = (input, value) => input.toLowerCase() === value.toLowerCase()
const yes = input => /^(y|yes|是)$/i.test(input)

// A fresh editor per question also discards readline's kill ring. Never send
// secret input, cursor redraws or completion candidates to the real terminal.
async function ask({ stdin, stderr, signal }, prompt, hidden) {
  signal.throwIfAborted()
  const output = new Writable({ write(chunk, _, done) {
    if (!hidden) stderr.write(chunk.toString())
    done()
  } })
  const controller = new AbortController()
  const closed = () => controller.abort()
  const input = new PassThrough()
  const rl = createInterface({ input, output, terminal: true, historySize: 0 })
  rl.once('SIGINT', closed)
  rl.once('close', closed)
  try {
    stdin.pipe(input)
    if (hidden) stderr.write(prompt)
    const answer = await rl.question(hidden ? '' : prompt,
      { signal: AbortSignal.any([controller.signal, signal]) })
    return answer.trim()
  } finally {
    stdin.unpipe(input)
    rl.close()
    output.end()
    if (hidden) stderr.write('\n')
  }
}

export async function runSetup(invoke, io) {
  let before
  try { before = await readSetup(invoke) }
  catch {
    io.stderr.write('Cannot read saved settings. Check the selected host with ivoraige settings, then retry ivoraige setup.\n')
    return io.signal.aborted ? 5 : 4
  }
  const restore = io.stdin.isRaw === true
  let result
  try {
    // Keep Windows console mode stable between questions. Release it before
    // waiting for a task so the regular CLI interrupt handler owns Ctrl+C.
    io.stdin.setRawMode(true)
    result = await configure(invoke, io, before)
  } finally {
    io.stdin.pause()
    // stdin.pause schedules readStop on the next tick. Switching a pending
    // read to cooked mode on Windows can otherwise wait for an extra Enter.
    await new Promise(resolve => setImmediate(resolve))
    io.stdin.setRawMode(restore)
  }
  return typeof result === 'number' ? result : printText(invoke, result, io)
}

async function configure(invoke, io, before) {
  const { stderr, directory, settingsDir } = io
  const draft = { locale: before.locale, languages: before.languages }
  const system = Intl.DateTimeFormat().resolvedOptions().locale
  const t = (en, zh) => (draft.locale ?? system).startsWith('zh') ? zh : en
  const line = text => stderr.write(text + '\n')
  line(t('Data folder  ', '数据目录  ') + plain(directory))
  if (settingsDir) line(t('Settings  ', '设置目录  ') + plain(settingsDir))
  line(t('Enter keeps the displayed value. /back returns. /skip leaves setup.',
    '回车保留当前值。输入 /back 返回，/skip 跳过设置。'))
  let services = setupServices(before.settings)
  let current = activeService(before.settings)
  const missing = t('unavailable', '不可用')
  const label = service => service ? plain(service.label) + (service.available ? '' :
    service.kind === 'repair' ? t(' (key missing)', '（缺少密钥）') : ' (' + missing + ')')
    : before.settings.selected ? missing : t('none', '未选择')
  const codes = translationLanguages.map(([code]) => code)
  const history = []
  let step = 'locale', choice, saved
  const next = id => { history.push(step); step = id }
  const invalid = () => line(t('Choose a listed value.', '请选择列表中的值。'))
  try {
    while (!saved) {
      const { source, target } = draft.languages
      const locale = draft.locale ?? 'auto'
      let prompt
      switch (step) {
        case 'locale':
          prompt = 'Interface language / 界面语言 (auto, en, zh) [' + plain(locale) + ']'
          break
        case 'source':
        case 'target': {
          const name = step === 'source' ? t('Source', '原文语言') : t('Target', '目标语言')
          prompt = name + ' (' + codes.join(', ') + ') [' + draft.languages[step] + ']'
          break
        }
        case 'service':
          services.forEach((row, i) => line('  ' + (i + 1) + '  ' +
            (row.kind === 'repair' ? t('Finish ', '继续设置 ') :
              row.kind === 'saved' ? t('Use ', '使用 ') : t('Add ', '添加 ')) + label(row)))
          prompt = t('Default service', '默认服务') + ' [' + label(choice ?? current) + ']'
          break
        case 'model': {
          const { models, defaults } = choice.preset
          if (models.length) line(models.slice(0, 6).map(row => row.id).join(', ') + (models.length > 6 ? ' …' : ''))
          else line(plain(defaults.baseURL))
          prompt = t('Model ID', '模型 ID') + ' [' + (draft.service.model || defaults.model) + ']'
          break
        }
        case 'secret':
          prompt = t('API key (hidden)', '密钥（隐藏输入）') +
            (choice.preset.placeholderCredential ? t(' [Enter for local]', ' [回车使用 local]') : '')
          break
        case 'confirm':
          line(t('Review  ', '确认设置  ') + plain(locale) + ' · ' + source + ' → ' + target +
            ' · ' + label(choice ?? current) + (draft.service?.model ? ' · ' + plain(draft.service.model) : ''))
          prompt = t('Save these settings? [y/N]', '保存以上设置？[y/N]')
          break
      }
      const value = await ask(io, prompt + ' > ', step === 'secret')
      if (value === '/skip') {
        await markSetup(invoke, 'cli', 'skipped')
        line(t('Return with ivoraige setup.', '可随时用 ivoraige setup 重新设置。'))
        return 0
      }
      if (value === '/back') { step = history.pop() ?? 'locale'; continue }
      if (step === 'locale') {
        if (value && !['auto', 'en', 'zh'].includes(value)) { invalid(); continue }
        if (value) draft.locale = value === 'auto' ? null : value
        next('source')
      } else if (step === 'source' || step === 'target') {
        const code = codes.find(item => same(value || draft.languages[step], item))
        if (!code || step === 'target' && code === source) { invalid(); continue }
        draft.languages = changeDefaultLanguage(draft.languages, step, code)
        next(step === 'source' ? 'target' : 'service')
      } else if (step === 'service') {
        if (!value) { next(choice?.kind === 'provider' ? 'model' : choice?.kind === 'repair' ? 'secret' : 'confirm'); continue }
        const row = services.find((item, i) => value === String(i + 1) || same(value, item.kind === 'repair' ? item.key : item.preset?.id ?? item.key))
        if (!row || (!row.available && row.kind !== 'repair')) { invalid(); continue }
        choice = row
        draft.service = { key: row.key }
        next(row.kind === 'provider' ? 'model' : row.kind === 'repair' ? 'secret' : 'confirm')
      } else if (step === 'model') {
        const model = value || draft.service.model || choice.preset.defaults.model
        if (!setupModel(choice.preset, model)) { invalid(); continue }
        draft.service.model = model
        next('secret')
      } else if (step === 'secret') {
        if (!value && !choice.preset.placeholderCredential) { invalid(); continue }
        draft.service.secret = value
        next('confirm')
      } else {
        if (!yes(value)) { line(t('No changes saved.', '未保存更改。')); return 0 }
        const writes = []
        let connectionId
        try {
          saved = await saveSetup(invoke, before, draft, 'cli', (field, id) => {
            writes.push(field)
            if (field === 'connection') connectionId = id
          })
        } catch (error) {
          if (io.signal.aborted) return 5
          if (error.details?.partialSave || writes.includes('connection'))
            line(t('Connection saved.', '连接已保存。'))
          if (writes.includes('credential')) line(t('Key saved. Do not submit it again.', '密钥已保存，无需再次提交。'))
          const latest = await readSetup(invoke).catch(() => null)
          if (latest) {
            current = activeService(latest.settings)
            services = setupServices(latest.settings)
            const written = connectionId && services.find(row => row.ref?.connectionId === connectionId)
            if (written) line(t('Saved service  ', '已保存的服务  ') + label(written))
            if (written?.kind === 'repair' || choice?.kind === 'repair' || error.details?.reason === 'setup-repair-required')
              line(t('Run ivoraige setup and choose Finish for the saved service. Confirm the destination before entering a key.',
                '重新运行 ivoraige setup，选择「继续设置」中的原连接，核对地址后再输入密钥。'))
            else if (written) line(t('Choose the saved service in ivoraige setup. No need to add it again.',
              '重新运行 ivoraige setup，选择已保存的服务，无需再次添加。'))
            line(t('Currently saved  ', '当前已保存  ') + plain(latest.locale ?? 'auto') + ' · ' +
              latest.languages.source + ' → ' + latest.languages.target + ' · ' + label(current))
            if (error.details?.reason === 'setup-stale') {
              // No write has been attempted. Only retain a key if its destination
              // is unchanged. Let the user review the new values before retrying.
              const sameRoute = latest.settings.revisions.routes === before.settings.revisions.routes
              const updated = services.find(row => row.key === choice?.key)
              if (choice && (choice.kind === 'repair' || !updated?.available || choice.kind === 'saved' && !sameRoute ||
                  JSON.stringify(choice.preset) !== JSON.stringify(updated.preset))) {
                choice = undefined
                draft.service = undefined
                step = 'service'
                history.splice(history.indexOf('service'))
              }
              before = latest
              line(t('Settings changed. Review again before saving.', '设置已变更，请重新确认。'))
              continue
            }
          }
          line(t('Could not verify all settings. Run ivoraige setup again to check what was saved.',
            '未能确认全部设置。请用 ivoraige setup 重新读取已保存的内容。'))
          return 4
        }
        if (draft.service) delete draft.service.secret
      }
    }
    line(t('Settings saved.', '设置已保存。'))
    const service = activeService(saved.settings)
    if (!service?.available) {
      line(t('Run ivoraige setup to choose a service before translating.', '翻译前可用 ivoraige setup 选择服务。'))
      return 0
    }
    const { source, target } = saved.languages
    const text = setupSamples[source]
    line(text + '  →  ' + target + ' · ' + label(service))
    if (!yes(await ask(io, t('Translate this sample? [y/N] > ', '要翻译这句示例吗？[y/N] > ')))) return 0
    return { text, source, target, modelRef: service.ref, routesRevision: saved.settings.revisions.routes, sample: true }
  } catch (error) {
    if (error.name !== 'AbortError' && !io.signal.aborted) throw error
    line(saved ? t('Settings kept.', '已保留设置。') : t('Setup canceled.', '已取消设置。'))
    return 5
  }
}
