// SPDX-License-Identifier: MIT
// User package selection and activation live in the DSH profile manifest.
// Delivery metadata travels with the same journal as its dependencies.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const legacyPdfSource = '@ivoraige/babeldoc-source'

export async function readPluginManifest(directory) {
  try { return JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error }
}

export function pluginSelection(profile, name) {
  return {
    dependency: profile.dependencies?.[name],
    enabled: profile.dsh?.profile?.bundles?.includes(name) ?? false,
    delivery: profile.ivoraige?.deliveries?.[name],
  }
}

export async function ownsPluginSource(directory, name) {
  const profile = await readPluginManifest(directory)
  return Object.hasOwn(profile.dependencies ?? {}, name) ||
    Object.hasOwn(profile.ivoraige?.deliveries ?? {}, name)
}

export function recordDelivery(profile, name, delivery) {
  // Keep a null entry on removal. Otherwise an older installedPdf setting
  // could re-enable the adapter at the next launch, undoing that choice.
  if (!delivery && name !== legacyPdfSource && !Object.hasOwn(profile.ivoraige?.deliveries ?? {}, name)) return
  profile.ivoraige ??= {}
  profile.ivoraige.deliveries ??= {}
  const installed = profile.ivoraige.deliveries[name]
  if (delivery && installed) {
    // Switching back should also work after a disable or repair. Keep just
    // one reference, never a chain of past installations or a second copy.
    const { previous, ...current } = installed
    delivery = { ...delivery, previous: current.deliveryId === delivery.deliveryId ? previous : current }
  }
  profile.ivoraige.deliveries[name] = delivery ?? null
}
