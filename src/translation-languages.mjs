export const translationLanguages = [
  ['en', '英语'], ['zh-CN', '简体中文'], ['zh-TW', '繁体中文'], ['ja', '日语'],
  ['ko', '韩语'], ['fr', '法语'], ['de', '德语'], ['es', '西班牙语'],
]

export const defaultTranslationLanguages = { source: 'en', target: 'zh-CN' }

export function changeDefaultLanguage(pair, field, code) {
  const other = field === 'source' ? 'target' : 'source'
  // Choosing the counterpart reverses direction instead of saving an unusable pair.
  return { ...pair, [field]: code, [other]: code === pair[other] ? pair[field] : pair[other] }
}
