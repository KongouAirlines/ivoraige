import { zh } from './locales/zh.mjs'

const normalize = text => text.normalize('NFKC').toLowerCase()

// Expand the advertised capabilities, without maintaining a second list of plugins.
const aliases = [
  ['layout', 'typesetting 版式 排版 布局'],
  ['formulas', 'equations 数学公式'],
  ['images', 'pictures 图片'],
  ['document structure', 'ocr 识别 扫描件 结构化'],
  ['markdown', '.md 标记语言'],
]

export function indexPlugins(plugins) {
  const categories = new Map()
  const entries = plugins.map(plugin => {
    const name = plugin.category?.trim() || 'Other'
    const category = normalize(name)
    if (!categories.has(category)) categories.set(category, name)
    const terms = [plugin.id, plugin.label, ...Object.values(plugin.labels ?? {}), plugin.description,
      name, ...(plugin.keywords ?? []), ...(plugin.download?.sources ?? [])]
    const text = normalize(terms.flatMap(term => [term, zh[term]]).join(' '))
    const extra = aliases.filter(([phrase]) => text.includes(phrase)).map(([, keywords]) => keywords)
    return { plugin, category, text: [text, ...extra].join(' ') }
  })
  return { categories, entries }
}

function matchesStatus(plugin, status) {
  if (status === 'installed') return plugin.installed
  if (status === 'available') return !plugin.installed && plugin.actions?.includes('install')
  if (status === 'attention') return plugin.pendingRestart || plugin.taskId || plugin.lastError ||
    plugin.unavailableCode === 'missing-template' ||
    (plugin.installed && plugin.enabled && plugin.readiness === 'unavailable')
  return true
}

export function filterPlugins({ entries }, { query, category, status }) {
  const words = normalize(query).trim().split(/\s+/)
  return entries.filter(entry => (!category || entry.category === category) &&
    matchesStatus(entry.plugin, status) && words.every(word => entry.text.includes(word)))
}
