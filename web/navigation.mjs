import { readPreference, writePreference } from './preferences.mjs'

export const navigate = path => {
  window.dispatchEvent(new CustomEvent('ivoraige:navigate', { detail: path }))
}

export const taskPath = id => `/tasks/${encodeURIComponent(id)}`
export const documentPath = id => `/workbench/${encodeURIComponent(id)}`
export const projectPath = id => `/projects/${encodeURIComponent(id)}`
export const projectTaskPath = (projectId, taskId) => `${projectPath(projectId)}${taskPath(taskId)}`

export function projectLocationFromPath(path) {
  const match = /^\/projects\/([^/?]+)(?:\/tasks\/([^/?]+))?$/.exec(path)
  if (!match) return null
  try { return { projectId: decodeURIComponent(match[1]), taskId: match[2] ? decodeURIComponent(match[2]) : null } }
  catch { return null }
}

export function openImported(result) {
  if (result.document?.id) navigate(documentPath(result.document.id))
  else if (result.taskId) navigate(taskPath(result.taskId))
  else throw new Error('导入结果缺少文档或任务编号。请在任务列表中查看记录。')
}

export function taskIdFromPath(path) {
  const project = projectLocationFromPath(path)
  if (project) return project.taskId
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
