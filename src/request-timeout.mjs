export const DEFAULT_TRANSLATION_TIMEOUT_MS = 120_000
// This runtime uses a native AbortSignal timer. Larger delays overflow the
// signed timer interval instead of safely extending a request's deadline.
export const MAX_TRANSLATION_TIMEOUT_MS = 2_147_483_647
export const isTranslationTimeout = value => Number.isSafeInteger(value) &&
  value >= 1 && value <= MAX_TRANSLATION_TIMEOUT_MS
