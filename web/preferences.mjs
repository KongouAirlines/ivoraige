export function readPreference(key) {
  try { return localStorage.getItem(key) } catch { return null }
}

export function writePreference(key, value) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch { /* The current window remains usable without persistent preferences. */ }
}
