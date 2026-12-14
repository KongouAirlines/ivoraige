import { readPreference, writePreference } from './preferences.mjs'

export const navigate = path => {
  window.dispatchEvent(new CustomEvent('ivoraige:navigate', { detail: path }))
}

export const taskPath = id => `/tasks/${encodeURIComponent(id)}`
export const projectPath = id => `/projects/${encodeURIComponent(id)}`
export const projectTaskPath = (projectId, taskId) => `${projectPath(projectId)}${taskPath(taskId)}`

export function projectDocumentPath(projectId, docId, { review = false, taskId, unit, target } = {}) {
  const path = `${projectPath(projectId)}/documents/${encodeURIComponent(docId)}${review ? '/review' : ''}`
  const params = new URLSearchParams()
  if (taskId) params.set('task', taskId)
  if (review && target) params.set('target', target)
  if (unit) params.set('unit', unit)
  return params.size ? `${path}?${params}` : path
}

export function projectLocationFromPath(path) {
  const separator = path.indexOf('?')
  const route = separator === -1 ? path : path.slice(0, separator)
  const query = new URLSearchParams(separator === -1 ? '' : path.slice(separator + 1))
  const match = /^\/projects\/([^/]+)(?:(?:\/tasks\/([^/]+))|(?:\/documents\/([^/]+)(\/review)?))?$/.exec(route)
  if (!match) return null
  try {
    const projectId = decodeURIComponent(match[1])
    return match[3]
      ? { projectId, documentId: decodeURIComponent(match[3]), review: Boolean(match[4]), directTaskId: query.get('task'),
          ...(match[4] && !query.has('task') && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(query.get('target') ?? '') &&
            query.get('target') !== 'auto' ? { reviewTarget: query.get('target') } : {}) }
      : { projectId, taskId: match[2] ? decodeURIComponent(match[2]) : null }
  } catch { return null }
}

export function taskIdFromPath(path) {
  const project = projectLocationFromPath(path)
  if (project) return project.taskId ?? null
  const match = /^\/tasks\/([^/?]+)(?:\?.*)?$/.exec(path)
  if (!match) return null
  try { return decodeURIComponent(match[1]) } catch { return null }
}

// Store only the focused task ID and route hint. The owner supplies status and results.
const resumeKey = domain => `ivoraige.focused-task.${domain}`

export function rememberTask(domain, id, previous, projectId) {
  if (!domain) return
  const key = resumeKey(domain)
  if (id) {
    writePreference(key, id)
    writePreference(`${key}.location`, projectId ? projectTaskPath(projectId, id) : taskPath(id))
  } else if (previous && readPreference(key) === previous) {
    writePreference(key, null)
    writePreference(`${key}.location`, null)
  }
}

export function restoreTaskLocation(domain) {
  if (!domain || location.hash) return
  try {
    const id = readPreference(resumeKey(domain))
    if (id) {
      const saved = readPreference(`${resumeKey(domain)}.location`)
      const path = saved && taskIdFromPath(saved) === id ? saved : taskPath(id)
      history.replaceState(history.state, '', `#${path}`)
    }
  } catch { /* A newly paired window can recover through the task list. */ }
}
