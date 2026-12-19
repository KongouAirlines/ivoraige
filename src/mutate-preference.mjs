// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util'
import { KernelError } from './errors.mjs'

// A guided setup can spend several IPC calls saving a connection. Compare
// the field the user saw, then guard the gap to the write with DSH's lock.
// Ordinary field edits retain the existing merge-under-lock behavior.
export async function mutatePreference(settings, namespace, changes, expected, current) {
  if (expected === undefined) return settings.mutate(namespace, changes)
  const form = settings.describe({ redactSecrets: true }).find(row => row.ns === namespace)
  if (!form) throw new KernelError('COMPONENT_MISSING', 'Preference settings are unavailable')
  const conflict = () => new KernelError('CONFLICT', 'Preferences changed while saving. Check the saved values.')
  if (!isDeepStrictEqual(current, expected)) throw conflict()
  try { return await settings.mutate(namespace, changes, form.revision) }
  catch (error) {
    if (error.code === 'SETTINGS_CONFLICT') throw conflict()
    throw error
  }
}
