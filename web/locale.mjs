import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { zh } from './locales/zh.mjs'

const context = new Context()
const chineseMessages = Object.assign(Object.create(null), zh)
const errorLabels = new Map(Object.entries({
  INVALID_ARGUMENT: 'Invalid input', UNAUTHORIZED: 'Authorization required',
  FORBIDDEN_HOST: 'Access denied', NOT_FOUND: 'Not found', CONFLICT: 'Conflicting change',
  PRECONDITION_FAILED: 'Action unavailable', UPSTREAM_FAILURE: 'Service failed',
  COMPONENT_MISSING: 'Component unavailable', INTERNAL: 'Internal error',
}))

// English source messages double as readable fallbacks. Only application
// copy enters the dictionary; document content and user labels pass through.
export function workbenchLocale(preference, languages) {
  const runtime = new LocaleRuntime(context, undefined, { preference, languages })
  runtime.register('ivoraige', 'zh', chineseMessages)
  const t = runtime.bind('ivoraige')
  const lang = runtime.getLocale().active === 'zh' ? 'zh-CN' : 'en'
  const dates = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })
  const numbers = new Intl.NumberFormat(lang)
  const languageNames = new Intl.DisplayNames([lang], { type: 'language' })
  return {
    lang, t,
    errorMessage(failure) {
      if (!failure) return ''
      if (typeof failure === 'string') return t(failure)
      const detail = failure.message ? t(failure.message) : ''
      const key = errorLabels.get(failure.code)
      if (!key) return detail || t('Request failed')
      const summary = t(key)
      return detail && detail !== summary ? t('{summary} — {detail}', { summary, detail }) : summary
    },
    date: value => value ? dates.format(new Date(value)) : '—',
    number: value => numbers.format(value),
    languageName: code => {
      try { return languageNames.of(code === 'zh-CN' ? 'zh-Hans' : code === 'zh-TW' ? 'zh-Hant' : code) || code }
      catch { return code }
    },
    label(labels, fallback) {
      const texts = Object.create(null)
      for (const [tag, value] of Object.entries(labels ?? {})) {
        if (typeof value === 'string' && value.trim()) texts[tag.toLowerCase()] = value
      }
      texts.en ??= fallback
      return texts[lang.toLowerCase()] ?? runtime.resolveText(texts)
    },
  }
}
