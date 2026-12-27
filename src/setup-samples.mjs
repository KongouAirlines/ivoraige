// SPDX-License-Identifier: MIT
export const setupSamples = {
  en: 'The afternoon train leaves at three.', 'zh-CN': '下午三点发车。', 'zh-TW': '下午三點發車。',
  ja: '午後の列車は三時に出発します。', ko: '오후 열차는 세 시에 출발합니다.',
  fr: 'Le train part à trois heures cet après-midi.', de: 'Der Zug fährt heute Nachmittag um drei Uhr ab.',
  es: 'El tren sale a las tres de la tarde.',
}

// The service test sends only one of these public examples. A client supplies
// the ID, never editor contents, a prompt, an endpoint or a credential.
export const trialSamples = [
  { id: 'sunrise', sourceLang: 'en', targetLang: 'zh-CN', sourceText: 'The sun rises in the east.' },
  { id: 'weather', sourceLang: 'zh-CN', targetLang: 'en', sourceText: '今天天气很好。' },
  { id: 'greeting', sourceLang: 'ja', targetLang: 'zh-CN', sourceText: 'おはようございます。' },
  { id: 'train', sourceLang: 'fr', targetLang: 'en', sourceText: setupSamples.fr },
]
