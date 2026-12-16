// Existing UI behavior tests run after a successful owner session exchange.
// Pairing failure and anonymous rendering have separate security tests.
export function setBrowserLanguages(window, languages) {
  Object.defineProperties(window.navigator, {
    language: { configurable: true, value: languages[0] },
    languages: { configurable: true, value: languages },
  })
}

export function mockOwnerSession(window, { languages = ['zh-CN'], generation = 'test-generation' } = {}) {
  setBrowserLanguages(window, languages)
  window.Headers = globalThis.Headers
  const fetchBusiness = window.fetch
  window.fetch = (url, options) => ['/api/host/session', '/api/host/session/refresh'].includes(String(url))
    ? Promise.resolve({ ok: true, status: 200, json: async () => ({
      csrfToken: 'a'.repeat(43), dataDomainRef: 'test-domain', generation,
    }) })
    : fetchBusiness(url, options)
}
