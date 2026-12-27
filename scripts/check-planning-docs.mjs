// SPDX-License-Identifier: MIT
// The small planning job runs after checkout, before any npm dependencies exist.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { parseRecord } from './followups.mjs'

const plan = 'docs/plan/0.1.x/'
const packages = plan + 'work-packages.md'
const rollout = plan + 'rollout.md'
const validation = plan + 'validation.md'
// V03 is a validation ID. Work-package IDs such as P03 have their own index.
const workId = /^(?!V)[A-Z]\d{2}$/

// GitHub-style anchors for the ATX headings used by the planning documents.
function slug(text) {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/<[^>]+>|&\w+;/g, '')
    .toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '').replaceAll(' ', '-')
}

function proseLines(source) {
  let fence
  return source.split(/\r?\n/).map(raw => {
    const line = raw.replace(/^(?: {0,3}> ?)+/, '')
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = undefined
      return ''
    }
    if (mark) { fence = mark[1]; return '' }
    return line
  })
}

function parse(file, source, report = () => {}) {
  const anchors = new Set(), explicit = new Set(), ids = new Set(), links = []
  const lines = proseLines(source)
  if (file.startsWith('docs/plan/follow-ups/') && !file.endsWith('/README.md'))
    ids.add(parseRecord(lines.join('\n'), file, 'planning').id)
  for (const [i, line] of lines.entries()) {
    const issue = message => report(file + ':' + (i + 1) + ': ' + message)
    const id = value => {
      if (ids.has(value)) issue('duplicate ID ' + value)
      ids.add(value)
    }
    const title = /^ {0,3}#{1,6}\s+(.+)/.exec(line)?.[1].replace(/\s+#+\s*$/, '').trim()
    if (title) {
      const base = slug(title)
      let key = base, suffix = 0
      while (anchors.has(key) && !explicit.has(key)) key = base + '-' + ++suffix
      if (explicit.has(key)) issue('duplicate anchor #' + key)
      anchors.add(key)
      if (workId.test(title)) id(title)
      if (file.startsWith(plan + 'validation/')) {
        const key = /^((?:[A-Z]-)?V\d{2}[\w.-]*)(?:\s|$)/.exec(title)?.[1]
        if (key) id(key)
      }
    }
    const prose = line.replace(/(`+).*?\1/g, '')
    for (const [, name] of prose.matchAll(/<a\s+(?:id|name)=["']([^"']+)["']/gi)) {
      if (anchors.has(name)) issue('duplicate anchor #' + name)
      anchors.add(name)
      explicit.add(name)
    }
    const cell = /^\s*\|\s*([^|]+)\|/.exec(prose)?.[1].trim()
    if (cell) {
      if (file === packages && workId.test(cell)) id(cell)
      if (file === rollout && /^\d{2}(?:\s|$)/.test(cell)) id(cell.slice(0, 2))
      if (file === validation) {
        const label = cell.replace(/<[^>]+>/g, '').trim()
        if (/^(?:[A-Z]-)?V\d{2}/.test(label)) {
          id(label)
          const anchor = label.toLowerCase().replaceAll('.', '-')
          if (!cell.includes('"' + anchor + '"') && !cell.includes("'" + anchor + "'"))
            issue('validation ID ' + label + ' needs #' + anchor)
        }
      }
    }
    // Inline links and images, reference definitions and angle-bracket destinations.
    for (const [, angle, url] of prose.matchAll(/(?:\]\(\s*|^\s*\[[^\]]+\]:\s*)(?:<([^>]+)>|((?:[^\s()]+|\([^()]*\))+))/g))
      links.push({ href: angle ?? url, issue })
  }
  return { anchors, explicit, ids, links }
}

export function checkPlanningDocs(paths, { files, read, previous }) {
  const errors = [], pages = new Map()
  const report = error => errors.push(error)
  const page = file => {
    if (!pages.has(file)) pages.set(file, parse(file, read(file), paths.includes(file) ? report : undefined))
    return pages.get(file)
  }
  for (const file of paths) {
    const current = page(file)
    const baseline = previous(file)
    if (baseline != null) {
      const old = parse(file, baseline)
      for (const id of old.ids) if (!current.ids.has(id)) report(file + ': missing ID ' + id)
      for (const key of old.explicit) if (!current.anchors.has(key)) report(file + ': missing anchor #' + key)
    }
    for (const { href, issue } of current.links) {
      if (/^(?:https?:|mailto:|\/\/)/i.test(href)) continue
      const [path, fragment = ''] = href.split('#')
      let target, anchor
      try {
        const local = decodeURIComponent(path.split('?')[0])
        target = local ? posix.join(posix.dirname(file), local).replace(/\/$/, '') : file
        anchor = decodeURIComponent(fragment)
      } catch { issue('invalid URL encoding ' + href); continue }
      if (!files.has(target)) {
        if (!anchor && [...files].some(name => name.startsWith(target + '/'))) continue
        issue('missing target ' + href)
      } else if (anchor && /\.md$/i.test(target) && !page(target).anchors.has(anchor)) {
        issue('broken anchor ' + href)
      }
    }
  }
  // Each indexed work package owns a detail section and a validation section.
  const sections = [plan + 'packages/', plan + 'validation/']
  if (files.has(packages) && paths.some(file => file === packages || sections.some(dir => file.startsWith(dir)))) {
    const catalog = page(packages).ids
    for (const section of sections) {
      const owners = new Set()
      for (const file of files) {
        if (!file.startsWith(section) || !file.endsWith('.md')) continue
        for (const id of page(file).ids) {
          if (!workId.test(id)) continue
          if (!catalog.has(id)) report(file + ': unlisted ID ' + id)
          if (owners.has(id)) report(file + ': duplicate ID ' + id)
          owners.add(id)
        }
      }
      for (const id of catalog) if (!owners.has(id)) report(section + ': missing heading ' + id)
    }
  }
  if (errors.length) throw new Error('Planning documentation errors:\n' + errors.join('\n'))
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true })
function trackedFiles() {
  // Match only regular files and enforce case even on Windows.
  return new Set(git('ls-files', '--stage', '-z').split('\0')
    .filter(entry => /^100(?:644|755) /.test(entry)).map(entry => entry.slice(entry.indexOf('\t') + 1)))
}

// The scope job has already checked the commit IDs, diff and eligibility.
export function checkPlanningChanges(changes, base = process.env.BASE_SHA, files = trackedFiles()) {
  const paths = changes.map(change => change.path)
  const added = new Set(changes.filter(change => change.status === 'A').map(change => change.path))
  checkPlanningDocs(paths, {
    files, read: file => readFileSync(file, 'utf8'),
    previous: file => added.has(file) ? null : git('show', base + ':' + file),
  })
  console.log('Checked ' + paths.length + ' planning documents')
}

if (import.meta.main) {
  const { isPlanningPath } = await import('./ci-scope.mjs')
  const files = trackedFiles()
  let paths = process.argv.slice(2).map(name => name.replaceAll('\\', '/').replace(/^\.\//, ''))
  if (paths.length === 1 && paths[0] === '--all') paths = [...files].filter(isPlanningPath)
  if (!paths.length || paths.some(file => !isPlanningPath(file) || !files.has(file)))
    throw new Error('Pass tracked planning Markdown paths or --all')
  checkPlanningChanges(paths.map(path => ({ path })), 'HEAD', files)
}
