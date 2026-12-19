// The first value in each list is the fresh-profile default.
export const firstRunChoices = {
  setup: ['welcome', 'locale', 'direction', 'startup', 'invite', 'complete', 'skipped'],
  tour: ['pending', 'sidebar', 'translation', 'projects', 'models', 'plugins', 'finish', 'complete', 'skipped'],
  checklist: ['expanded', 'collapsed', 'hidden'],
  tray: ['pending', 'complete', 'skipped'],
  cli: ['pending', 'complete', 'skipped'],
}

// The host serializes progress as a single document. A different entry
// may have saved an unrelated field during a tour. Retry the same edit
// once only on an explicit conflict, never on a lost acknowledgement.
export async function saveProgress(previous, changes, read, save) {
  try { return await save(previous.revision) }
  catch (error) {
    if (error.details?.reason !== 'progress') throw error
    const { progress } = await read()
    if (Object.keys(changes).some(key => progress[key] !== previous[key])) throw error
    return save(progress.revision)
  }
}
