import { execFileSync } from 'node:child_process'
import { Marked } from 'marked'
import { gfmHeadingId } from 'marked-gfm-heading-id'
import { readFile, writeFile, mkdir, cp, realpath } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'

export const guideNames = ['installation-guide.md', 'workbench-guide.md', 'pdf-guide.md', 'settings-guide.md', 'prompt-library-guide.md', 'mcp-guide.md', 'capabilities.md']
export const rootNames = ['README.md', 'README.zh-CN.md', 'THIRD_PARTY.md', 'CONTRIBUTING.md', 'SECURITY.md']
export const licenseNames = ['LICENSE', 'COPYING', 'COPYING.LESSER']
export const guideDir = 'docs/plan/0.1.0'
// Markdown keeps its source paths in the installed tree. Browser pages live
// side by side, including guides from a different documentation directory.
export const guideFiles = [
  ...guideNames.map(name => guideDir + '/' + name),
  'docs/plan/0.1.x/host-control-guide.md',
].map(source => ({ source, html: posix.basename(source, '.md') + '.html' }))
const guidePages = new Map(guideFiles.map(({ source, html }) => [source, html]))
const packagedDocs = [...rootNames, ...guidePages.keys()]
const origin = 'https://github.com/KongouAirlines/ivoraige'

function git(root, ...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }
export async function releaseInfo(root) {
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  try {
    // Git otherwise silently discovers a parent checkout for an unpacked archive.
    if (await realpath(git(root, 'rev-parse', '--show-toplevel')) !== await realpath(root)) throw new Error('No Git checkout at source root')
    const commit = git(root, 'rev-parse', 'HEAD')
    const dirty = Boolean(git(root, 'status', '--porcelain', '--untracked-files=normal'))
    return { version, sourceCommit: commit, sourceTree: dirty ? 'modified' : 'clean',
      sourceUrl: dirty ? null : `${origin}/tree/${commit}`,
      sourceCommitUrl: `${origin}/commit/${commit}` }
  } catch {
    return { version, sourceCommit: null, sourceTree: 'unavailable', sourceUrl: null, sourceCommitUrl: null }
  }
}

export function exactSourceLinks(markdown, info) {
  if (!info.sourceCommit) return markdown
  return markdown.replaceAll(`${origin}/blob/main/`, `${origin}/blob/${info.sourceCommit}/`)
    .replaceAll(`${origin}/tree/main/`, `${origin}/tree/${info.sourceCommit}/`)
}

function escapeHtml(text) { return String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;') }
function sourceTarget(path, info) { return `${origin}/blob/${info.sourceCommit ?? 'main'}/${path}` }
function guideTarget(href, info, sourceName) {
  if (/^(?:https?:|mailto:|#)/.test(href)) return href
  const [path, anchor] = href.split('#', 2)
  const source = posix.join(posix.dirname(sourceName), path)
  const target = guidePages.get(source) ?? sourceTarget(source, info)
  return anchor ? target + '#' + anchor : target
}
export function guideHtml(markdown, info, name = 'pdf-guide.md') {
  const sourceName = guideFiles.find(file => posix.basename(file.source) === name)?.source ?? name
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1] ?? name.replace(/\.md$/, '')
  const parser = new Marked({ gfm: true, renderer: {
    link({ href, title: linkTitle, tokens }) {
      const target = guideTarget(href, info, sourceName)
      const label = this.parser.parseInline(tokens)
      return `<a href="${escapeHtml(target)}"${linkTitle ? ` title="${escapeHtml(linkTitle)}"` : ''}>${label}</a>`
    },
    // Keep only standalone, empty anchor markers. Raw HTML and examples
    // inside fenced code retain the normal escaping rules.
    paragraph({ text }) {
      return /^<a id="[a-z][a-z0-9-]*"><\/a>$/.test(text) ? text + '\n' : false
    },
    html({ text }) { return escapeHtml(text) },
  } })
  parser.use(gfmHeadingId())
  const body = parser.parse(exactSourceLinks(markdown, info))
  const status = info.sourceTree === 'clean'
    ? `<a href="${info.sourceUrl}">源码 ${info.sourceCommit.slice(0, 12)}</a>`
    : info.sourceTree === 'modified'
      ? `本地修改构建 · 基础提交 <a href="${info.sourceCommitUrl}">${info.sourceCommit.slice(0, 12)}</a>；本页面内容可能未包含在该提交中`
      : '源码来源未知；此构建未包含 Git 元数据，无法证明其对应的提交'
  return `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · ivoraige</title><style>body{font:16px/1.7 system-ui,sans-serif;max-width:48rem;margin:2rem auto;padding:0 1.2rem;color:#223;background:#fafbfc}a{color:#2459a6}code{background:#e8edf4;padding:.1em .3em;border-radius:3px}pre{overflow:auto;padding:1rem;background:#e8edf4;border-radius:6px}pre code{padding:0}li{margin:.35em 0}header{padding:1rem;border:1px solid #ccd5df;border-radius:8px;background:white}main{margin-top:2rem}h1,h2,h3{line-height:1.3}table{border-collapse:collapse;display:block;overflow:auto}td,th{border:1px solid #ccd5df;padding:.4rem .6rem}</style></head><body><header>ivoraige ${escapeHtml(info.version)} · ${status}<br><small>随此安装包固定的指南。需要查看完整文档时，请使用包内 docs/plan/。</small></header><main>${body}</main></body></html>\n`
}

export async function buildWebGuides(root, outdir) {
  const info = await releaseInfo(root)
  await mkdir(outdir, { recursive: true })
  for (const { source, html } of guideFiles) {
    const markdown = await readFile(join(root, source), 'utf8')
    await writeFile(join(outdir, html), guideHtml(markdown, info, source))
  }
  await writeFile(join(outdir, 'release-info.json'), JSON.stringify(info, null, 2) + '\n')
  await validateWebGuideLinks(outdir)
  return info
}

export async function validateWebGuideLinks(outdir) {
  const failures = []
  const pages = new Map()
  for (const { html } of guideFiles) {
    const content = await readFile(join(outdir, html), 'utf8')
    const ids = new Set(Array.from(content.matchAll(/<[^>]+ id="([^"]+)"/g), match => match[1]))
    pages.set(html, { content, ids })
  }
  for (const [name, { content }] of pages) {
    for (const [, href] of content.matchAll(/href="([^"]+)"/g)) {
      if (/^(?:https?:|mailto:)/.test(href)) continue
      const [file, fragment] = href.split('#', 2)
      const target = pages.get(file || name)
      if (!target || (fragment && !target.ids.has(decodeURIComponent(fragment))))
        failures.push(`${name}: missing ${href}`)
    }
  }
  if (failures.length) throw new Error(`Bundled HTML guides have broken links:\n${failures.join('\n')}`)
}

const shipped = new Set([...packagedDocs, ...licenseNames, 'docs/assets/0.1.0/workbench.jpg'])
export function portableLinks(markdown, sourceName, info) {
  const sourceDir = dirname(join('/', sourceName))
  return exactSourceLinks(markdown, info).replace(/(!?\[[^\]]*\]\()([^)]*)(\))/g, (whole, open, href, close) => {
    if (!href || /^(?:https?:|mailto:|#)/.test(href)) return whole
    const [path, anchor = ''] = href.split('#', 2)
    const target = relative('/', resolve(sourceDir, path)).replaceAll('\\', '/')
    if (shipped.has(target)) return whole
    return `${open}${sourceTarget(target, info)}${anchor ? `#${anchor}` : ''}${close}`
  })
}

export async function copyUserDocs(root, destination) {
  const info = await releaseInfo(root)
  for (const name of packagedDocs) {
    const source = join(root, name)
    const output = join(destination, name)
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, portableLinks(await readFile(source, 'utf8'), name, info))
  }
  for (const name of licenseNames) await cp(join(root, name), join(destination, name))
  await mkdir(join(destination, 'docs/assets/0.1.0'), { recursive: true })
  await cp(join(root, 'docs/assets/0.1.0/workbench.jpg'), join(destination, 'docs/assets/0.1.0/workbench.jpg'))
  await validatePackagedLinks(destination, info)
  return info
}

export async function validatePackagedLinks(destination, info = null) {
  const failures = []
  for (const name of packagedDocs) {
    const content = await readFile(join(destination, name), 'utf8')
    if (info?.sourceCommit && new RegExp(`https://github\\.com/KongouAirlines/ivoraige/(?:blob|tree)/main/`).test(content))
      failures.push(`${name}: mutable main source link remains`)
    for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const href = match[1].split('#')[0]
      if (!href || /^(?:https?:|mailto:)/.test(href)) continue
      const target = resolve(dirname(join(destination, name)), decodeURIComponent(href))
      if (!target.startsWith(`${resolve(destination)}${sep}`)) { failures.push(`${name}: escapes package: ${href}`); continue }
      try { await readFile(target) } catch { failures.push(`${name}: missing ${href}`) }
    }
  }
  if (failures.length) throw new Error(`Packaged documentation has broken links:\n${failures.join('\n')}`)
}
