import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, cp } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildWebGuides, copyUserDocs, guideDir, guideFiles, guideHtml, guideNames, licenseNames, releaseInfo, rootNames, validateWebGuideLinks } from '../scripts/release-docs.mjs'
import { verifyCandidate, verifyRelease } from '../scripts/verify-release.mjs'
import { stageNpmPackage } from '../scripts/pack-npm.mjs'
import { stagePortablePlugins } from '../scripts/portable-plugins.mjs'
import { portableLauncher } from '../scripts/portable-launcher.mjs'
import { shellLauncherFiles } from '../src/host-artifacts.mjs'
import { create as createTar } from 'tar'

const bins = { ivoraige: './src/cli.mjs', 'ivoraige-plugins': './src/plugin-install.mjs' }
const shebang = '#!/usr/bin/env node'
const binBody = '// keep CRLF and UTF-8: café\r\nexport {}\r\n'
const promptGuide = `${guideDir}/prompt-library-guide.md`
const hostGuide = 'docs/plan/0.1.x/host-control-guide.md'
const hostAnchor = 'optional-windows-entries'
const repositoryUrl = 'https://github.com/KongouAirlines/ivoraige'

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`)
}
async function fixture(root) {
  await mkdir(join(root, guideDir), { recursive: true })
  await mkdir(join(root, 'docs/assets/0.1.0'), { recursive: true })
  await writeFile(join(root, 'docs/assets/0.1.0/workbench.jpg'), 'test image')
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'ivoraige', version: '1.2.3', private: true, type: 'module', bin: bins,
    files: ['src/', ...shellLauncherFiles(), 'dist/web/', 'dist/dsh.mjs', 'dist/DSH-LICENSE.txt', 'dist/THIRD_PARTY_LICENSES.txt',
      ...rootNames, ...licenseNames, ...guideFiles.map(({ source }) => source), 'docs/assets/0.1.0/workbench.jpg'] }))
  await writeFile(join(root, '.gitignore'), 'dist/\nstage/\narchive.zip\narchive.tgz\nbuild-evidence.json\n')
  await mkdir(join(root, 'src'))
  for (const name of ['app.mjs', 'launch.mjs', 'web-launch.mjs', 'web-assets.mjs', 'mcp.mjs', 'host-artifacts.mjs',
    'windows-native.mjs', 'host-maintenance.mjs', 'host-shell.mjs', 'data-directory.mjs',
    'host-transport.mjs', 'host-error-details.mjs', 'host-bootstrap.mjs', 'host-windows-pipe.mjs',
    'store-lock.mjs', 'http.mjs', 'records.mjs',
    'host-notification.mjs', 'host-client.mjs']) await writeFile(join(root, 'src', name), '// test fixture\n')
  for (const name of [...Object.values(bins), 'src/non-bin.mjs'])
    await writeFile(join(root, name), shebang + '\r\n' + binBody)
  for (const name of shellLauncherFiles()) {
    const file = join(root, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '// fixture ' + name + '\n')
  }
  for (const name of ['babeldoc', 'mineru']) {
    const directory = join(root, 'plugins', name)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), JSON.stringify({ files: ['index.mjs'] }))
    await writeFile(join(directory, 'index.mjs'), '// plugin fixture\n')
  }
  await writeFile(join(root, 'scripts/build.mjs'), `import { mkdir, writeFile } from 'node:fs/promises'
await mkdir('dist', { recursive: true })
for (const name of ['dsh.mjs', 'DSH-LICENSE.txt', 'THIRD_PARTY_LICENSES.txt'])
  await writeFile('dist/' + name, 'fixture build: ' + name + '\\n')
`)
  // Match the real Web builder: guides must be generated even from empty dist/web.
  await writeFile(join(root, 'scripts/build-web.mjs'), `import { mkdir, writeFile } from 'node:fs/promises'
import { buildWebGuides } from ${JSON.stringify(new URL('../scripts/release-docs.mjs', import.meta.url).href)}
await mkdir('dist/web', { recursive: true })
for (const name of ['index.html', 'app.js', 'app.css'])
  await writeFile('dist/web/' + name, 'fixture build: ' + name + '\\n')
await buildWebGuides(process.cwd(), 'dist/web')
`)
  for (const name of rootNames) await writeFile(join(root, name), '# Document\n\n[Guide](docs/plan/0.1.0/pdf-guide.md) · [License](LICENSE)\n')
  for (const name of licenseNames) await writeFile(join(root, name), Buffer.from(`${name}: exact UTF-8 bytes \r\n`, 'utf8'))
  await mkdir(join(root, 'sidecars/babeldoc'), { recursive: true })
  for (const name of ['server.py', 'requirements.lock', 'README.md', 'LICENSE', 'COPYING'])
    await writeFile(join(root, 'sidecars/babeldoc', name), `separate PDF component: ${name}\n`)
  for (const name of ['README.md', 'README.zh-CN.md']) await writeFile(join(root, name), `# Document

[PDF](${guideDir}/pdf-guide.md) · [License](LICENSE)
[Prompts](${promptGuide}) · [Optional entries](${hostGuide}#${hostAnchor})
[CLI on GitHub](${repositoryUrl}/blob/main/src/cli.mjs#L7)
`)
  for (const { source, html } of guideFiles) {
    const file = join(root, source)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, `# ${html}\n\n[PDF](${source === hostGuide ? '../0.1.0/' : ''}pdf-guide.md)\n`)
  }
  await writeFile(join(root, guideDir, 'installation-guide.md'), `# Installation

[Prompts](prompt-library-guide.md) · [Optional entries](../0.1.x/host-control-guide.md#${hostAnchor})
[CLI source](../../../src/cli.mjs#L7)
`)
  await writeFile(join(root, promptGuide), '# Prompt library\n\n[PDF](pdf-guide.md)\n')
  await writeFile(join(root, hostGuide), '# Host control\n\n## Optional Windows entries\n\n[Prompts](../0.1.0/prompt-library-guide.md)\n')
  run('git', ['init', '-q'], root)
  run('git', ['add', '.'], root)
  run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'], root)
  run('git', ['tag', 'v1.2.3'], root)
}
async function archiveFixture(root) {
  const info = await buildWebGuides(root, join(root, 'dist/web'))
  run(process.execPath, ['scripts/build-web.mjs'], root)
  const stage = join(root, 'stage')
  await mkdir(join(stage, 'app/dist'), { recursive: true })
  await copyUserDocs(root, join(stage, 'app'))
  await cp(join(root, 'dist/web'), join(stage, 'app/dist/web'), { recursive: true })
  // Placeholder files test archive validation only; they are not executable Windows evidence.
  for (const name of ['runtime/node.exe', 'runtime/NODE-LICENSE.txt',
    'app/dist/dsh.mjs', 'app/dist/host/win32-x64/ivoraige.node']) {
    await mkdir(join(stage, name, '..'), { recursive: true })
    await writeFile(join(stage, name), 'fixture')
  }
  await writeFile(join(stage, 'ivoraige.cmd'), portableLauncher)
  await cp(join(root, 'src'), join(stage, 'app/src'), { recursive: true })
  await stagePortablePlugins(root, join(stage, 'app'))
  for (const name of shellLauncherFiles()) {
    const file = join(stage, 'app', name)
    await mkdir(dirname(file), { recursive: true })
    await cp(join(root, name), file)
  }
  await cp(join(root, 'package.json'), join(stage, 'app/package.json'))
  const archive = join(root, 'archive.zip')
  run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-a', '-c', '-f', archive, '-C', stage, '.'], root)
  const bytes = await readFile(archive)
  const evidence = { version: info.version, source: info, output: archive, bytes: bytes.length,
    nativeHostSha256: createHash('sha256').update('fixture').digest('hex'),
    sha256: createHash('sha256').update(bytes).digest('hex') }
  const evidencePath = join(root, 'build-evidence.json')
  await writeFile(evidencePath, JSON.stringify(evidence))
  return { info, archive, evidencePath }
}

test('bundled Markdown renders guide structure and keeps heading anchors', () => {
  const info = { version: '1.2.3', sourceTree: 'unavailable', sourceCommit: null, sourceUrl: null, sourceCommitUrl: null }
  const html = guideHtml('# 安装指南\n\n## 开始前\n\n**重要**\n\n| A | B |\n| --- | --- |\n| x | y |\n\n```powershell\nfoo\n```\n\n[Jump](#开始前)\n', info, 'installation-guide.md')
  assert.match(html, /<title>安装指南 · ivoraige<\/title>/)
  assert.match(html, /<h2 id="开始前">/)
  assert.match(html, /<strong>重要<\/strong>/)
  assert.match(html, /<table>/)
  assert.match(html, /<pre><code class="language-powershell">foo/)
  assert.match(html, /href="#开始前"/)
  assert.doesNotMatch(html, /源码 null/)
})

test('offline guide links resolve to real sections and only empty anchor markers survive HTML escaping', async () => {
  const out = await mkdtemp(join(tmpdir(), 'ivoraige-guide-links-'))
  try {
    const info = { version: '1.2.3', sourceTree: 'unavailable' }
    for (const { html } of guideFiles) await writeFile(join(out, html), guideHtml('# Guide\n', info))
    const install = join(out, 'installation-guide.html')
    const pdf = join(out, 'pdf-guide.html')
    await writeFile(install, guideHtml('# Guide\n\n[PDF](pdf-guide.md#mineru-pdf)\n\n[Jump](#%E8%AE%BE%E7%BD%AE)\n\n## 设置\n', info, 'installation-guide.md'))
    const rendered = guideHtml('# PDF\n\n<a id="mineru-pdf"></a>\n\n[Here](#mineru-pdf)\n\n<a id="other" title="extra"></a>\n\n' +
      '~~~html\n<a id="example"></a>\n~~~\n', info)
    assert.match(rendered, /<a id="mineru-pdf"><\/a>/)
    assert.doesNotMatch(rendered, /<a id="(?:other|example)"/)
    await writeFile(pdf, rendered)
    await validateWebGuideLinks(out)
    await writeFile(pdf, rendered.replace('id="mineru-pdf"', 'id="changed"'))
    await assert.rejects(validateWebGuideLinks(out), error =>
      error.message.includes('installation-guide.html: missing pdf-guide.html#mineru-pdf') &&
      error.message.includes('pdf-guide.html: missing #mineru-pdf'))
  } finally { await rm(out, { recursive: true, force: true }) }
})

test('the npm manifest and release renderer ship the same eight guides', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const guides = guideFiles.map(({ source }) => source)
  assert.equal(guideFiles.length, 8)
  assert.equal(new Set(guideFiles.map(({ html }) => html)).size, 8)
  assert.deepEqual([...guideNames.map(name => `${guideDir}/${name}`), hostGuide].sort(), guides.toSorted())
  assert.deepEqual(manifest.files.filter(name => /^docs\/plan\/[^/]+\/[^/]+\.md$/.test(name)).sort(), guides.toSorted())
})

test('MinerU staging excludes local Python bytecode from the independent bridge', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-mineru-package-fixture-'))
  try {
    await fixture(root)
    const manifestPath = join(root, 'package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.files.push('plugins/mineru/')
    await writeFile(manifestPath, JSON.stringify(manifest))
    const plugin = join(root, 'plugins/mineru')
    await mkdir(join(plugin, '__pycache__'), { recursive: true })
    for (const name of ['index.mjs', 'pdf_content.py', 'pdf_pages.py', 'pdf_recovery.py', 'pdf_render.py', 'pdf_tagged.py', 'runner.py', 'package.json'])
      await writeFile(join(plugin, name), name)
    await writeFile(join(plugin, '__pycache__/runner.cpython-312.pyc'), 'local bytecode')
    await buildWebGuides(root, join(root, 'dist/web'))
    run(process.execPath, ['scripts/build.mjs'], root)
    const stage = join(root, 'stage/package')
    await stageNpmPackage(root, stage)
    assert.deepEqual((await readdir(join(stage, 'scripts'))).sort(),
      shellLauncherFiles().filter(name => name.startsWith('scripts/')).map(name => name.slice('scripts/'.length)).sort())
    assert.deepEqual(await readdir(join(stage, 'tray')), ['bridge.mjs'])
    assert.deepEqual((await readdir(join(stage, 'plugins/mineru'))).sort(),
      ['index.mjs', 'package.json', 'pdf_content.py', 'pdf_pages.py', 'pdf_recovery.py', 'pdf_render.py', 'pdf_tagged.py', 'runner.py'])
    manifest.files.push('scripts/')
    await writeFile(manifestPath, JSON.stringify(manifest))
    await assert.rejects(stageNpmPackage(root, stage), /allowlist includes an unexpected shell file: scripts\//)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('npm release validation binds actual tarball files to the clean tagged source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-npm-release-fixture-'))
  try {
    await fixture(root)
    const info = await buildWebGuides(root, join(root, 'dist/web'))
    run(process.execPath, ['scripts/build.mjs'], root)
    run(process.execPath, ['scripts/build-web.mjs'], root)
    const stage = join(root, 'stage/package')
    await stageNpmPackage(root, stage)
    for (const name of Object.values(bins)) {
      assert.deepEqual(await readFile(join(root, name)), Buffer.from(shebang + '\r\n' + binBody))
      assert.deepEqual(await readFile(join(stage, name)), Buffer.from(shebang + '\n' + binBody))
    }
    assert.deepEqual(await readFile(join(stage, 'src/non-bin.mjs')), Buffer.from(shebang + '\r\n' + binBody))
    const pinned = `${repositoryUrl}/blob/${info.sourceCommit}/src/cli.mjs#L7`
    for (const name of ['README.md', 'README.zh-CN.md']) {
      const readme = await readFile(join(stage, name), 'utf8')
      assert.ok(readme.includes(`](${promptGuide})`))
      assert.ok(readme.includes(`](${hostGuide}#${hostAnchor})`))
      assert.ok(readme.includes(`](${pinned})`))
    }
    const installation = await readFile(join(stage, guideDir, 'installation-guide.md'), 'utf8')
    assert.ok(installation.includes('](prompt-library-guide.md)'))
    assert.ok(installation.includes(`](../0.1.x/host-control-guide.md#${hostAnchor})`))
    assert.ok(installation.includes(`](${pinned})`))
    for (const { source, html } of guideFiles) {
      assert.ok((await readFile(join(stage, source), 'utf8')).length)
      assert.ok((await readFile(join(stage, 'dist/web', html), 'utf8')).length)
    }
    const installedHtml = await readFile(join(stage, 'dist/web/installation-guide.html'), 'utf8')
    assert.ok(installedHtml.includes('href="prompt-library-guide.html"'))
    assert.ok(installedHtml.includes(`href="host-control-guide.html#${hostAnchor}"`))
    assert.ok(installedHtml.includes(`href="${pinned}"`))
    const hostHtml = await readFile(join(stage, 'dist/web/host-control-guide.html'), 'utf8')
    assert.ok(hostHtml.includes(`id="${hostAnchor}"`))
    assert.ok(hostHtml.includes('href="prompt-library-guide.html"'))
    for (const name of licenseNames)
      assert.deepEqual(await readFile(join(stage, name)), await readFile(join(root, name)))
    for (const name of ['server.py', 'requirements.lock', 'README.md', 'LICENSE', 'COPYING'])
      await assert.rejects(readFile(join(stage, 'sidecars/babeldoc', name)), { code: 'ENOENT' })
    const archive = join(root, 'archive.tgz'), evidencePath = join(root, 'build-evidence.json')
    const repack = async (registry = false) => {
      await createTar({ file: archive, cwd: join(root, 'stage'), gzip: true }, ['package'])
      const bytes = await readFile(archive)
      await writeFile(evidencePath, JSON.stringify({ format: 'npm-tarball', version: info.version, source: info,
        output: 'archive.tgz', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
        ...(registry ? { registry: true } : {}) }))
    }
    await repack()
    // A retained ignored file must neither invalidate a clean archive nor certify an extra member.
    const staleWeb = join(root, 'dist/web/stale-private-page.html')
    await writeFile(staleWeb, 'stale generated file')
    const checked = await verifyRelease(root, 'v1.2.3', evidencePath)
    await assert.rejects(readFile(staleWeb), { code: 'ENOENT' })
    assert.equal(checked.format, 'npm-tarball')
    assert.equal(checked.sourceCommit, info.sourceCommit)
    assert.equal(checked.tag, 'v1.2.3')
    const candidate = await verifyCandidate(root, info.sourceCommit, evidencePath)
    assert.equal(candidate.scope, 'build-candidate')
    assert.equal(candidate.tag, undefined)
    assert.equal(candidate.sha256, checked.sha256)
    await assert.rejects(verifyCandidate(root, 'HEAD', evidencePath), /full source commit/)
    await assert.rejects(verifyCandidate(root, '0'.repeat(40), evidencePath), /differs from the source checkout/)
    await assert.rejects(verifyRelease(root, info.sourceCommit, evidencePath), /differs from package version/)
    // Registry preparation is explicit and the verifier must honor that mode,
    // without ever changing the source manifest or publishing.
    await stageNpmPackage(root, stage, { registry: true })
    assert.equal(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).private, true)
    assert.equal(JSON.parse(await readFile(join(stage, 'package.json'), 'utf8')).private, undefined)
    await repack(true)
    assert.equal((await verifyCandidate(root, info.sourceCommit, evidencePath)).scope, 'build-candidate')
    await repack()
    await assert.rejects(verifyCandidate(root, info.sourceCommit, evidencePath), /differs from release source\/build: package\.json/)
    await stageNpmPackage(root, stage)
    await repack()
    const stagedStaleWeb = join(stage, 'dist/web/stale-private-page.html')
    await writeFile(staleWeb, 'stale generated file')
    await writeFile(stagedStaleWeb, 'stale generated file')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /unexpected files: dist\/web\/stale-private-page\.html/)
    await rm(stagedStaleWeb)
    await repack()
    const bridge = join(stage, 'tray/bridge.mjs')
    await rm(bridge)
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /missing tray\/bridge\.mjs/)
    await assert.rejects(verifyCandidate(root, info.sourceCommit, evidencePath), /missing tray\/bridge\.mjs/)
    await writeFile(bridge, '// modified bridge\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /differs from release source\/build: tray\/bridge\.mjs/)
    await cp(join(root, 'tray/bridge.mjs'), bridge)
    const nativeTray = join(stage, 'tray/ivoraige-tray.exe')
    await writeFile(nativeTray, 'native tray fixture')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /contains a shell build artifact: tray\/ivoraige-tray\.exe/)
    await rm(nativeTray)
    await writeFile(join(stage, 'COPYING.LESSER'), 'modified license')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /differs from release source\/build: COPYING\.LESSER/)
    await cp(join(root, 'COPYING.LESSER'), join(stage, 'COPYING.LESSER'))
    const app = join(stage, 'src/app.mjs')
    await writeFile(app, '// different application\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /differs from release source\/build: src\/app.mjs/)
    await cp(join(root, 'src/app.mjs'), app)
    const bundle = join(stage, 'dist/web/app.js')
    await writeFile(bundle, 'tampered executable bundle\n')
    await writeFile(join(root, 'dist/web/app.js'), 'tampered executable bundle\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /differs from release source\/build: dist\/web\/app.js/)
    await cp(join(root, 'dist/web/app.js'), bundle)
    const missingHostGuide = join(stage, hostGuide)
    await rm(missingHostGuide)
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), { message: `Npm tarball is missing ${hostGuide}` })
    await cp(join(root, hostGuide), missingHostGuide)
    const html = join(stage, 'dist/web/prompt-library-guide.html'), localHtml = join(root, 'dist/web/prompt-library-guide.html')
    const originalHtml = await readFile(localHtml)
    await writeFile(html, 'stale guide'); await writeFile(localHtml, 'stale guide')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /differs from release source\/build: dist\/web\/prompt-library-guide\.html/)
    await writeFile(html, originalHtml); await writeFile(localHtml, originalHtml)
    await writeFile(join(stage, 'unexpected-secret.txt'), 'fixture only')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /unexpected files/)
    await rm(join(stage, 'unexpected-secret.txt'))
    await rm(join(stage, 'dist/dsh.mjs'))
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /missing dist\/dsh.mjs/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('source archive without Git builds honest guide metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-source-archive-'))
  try {
    await fixture(root)
    await rm(join(root, '.git'), { recursive: true })
    const info = await buildWebGuides(root, join(root, 'dist/web'))
    assert.equal(info.sourceTree, 'unavailable')
    assert.equal(info.sourceCommit, null)
    assert.equal(info.sourceUrl, null)
    assert.match(await readFile(join(root, 'dist/web/pdf-guide.html'), 'utf8'), /源码来源未知/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('release validation checks tag, generated metadata and actual ZIP bytes',
  { skip: !['win32', 'darwin'].includes(process.platform) }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-release-fixture-'))
  try {
    await fixture(root)
    const { info, archive, evidencePath } = await archiveFixture(root)
    const originalEvidence = JSON.parse(await readFile(evidencePath, 'utf8'))
    await writeFile(evidencePath, JSON.stringify({ ...originalEvidence, nativeHostSha256: '0'.repeat(64) }))
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /host binding differs/)
    await writeFile(evidencePath, JSON.stringify(originalEvidence))
    const members = execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-tf', archive], { encoding: 'utf8' }).trim().split(/\r?\n/)
    for (const name of licenseNames) {
      assert.deepEqual(await readFile(join(root, 'stage/app', name)), await readFile(join(root, name)))
      const member = members.find(value => value.replaceAll('\\', '/').replace(/^\.\//, '') === `app/${name}`)
      assert.ok(member, `archive includes app/${name}`)
      assert.deepEqual(execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xOf', archive, member]), await readFile(join(root, name)))
    }
    for (const path of Object.values(bins)) {
      const name = path.slice(2)
      const member = members.find(value => value.replaceAll('\\', '/').replace(/^\.\//, '') === `app/${name}`)
      assert.ok(member, `archive includes app/${name}`)
      assert.deepEqual(execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xOf', archive, member]),
        Buffer.from(shebang + '\r\n' + binBody))
    }
    assert.equal((await verifyRelease(root, 'v1.2.3', evidencePath)).sourceCommit, info.sourceCommit)
    const repack = async () => {
      await rm(archive)
      run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-a', '-c', '-f', archive, '-C', join(root, 'stage'), '.'], root)
      const bytes = await readFile(archive)
      await writeFile(evidencePath, JSON.stringify({ ...originalEvidence,
        bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }))
    }
    const launcher = join(root, 'stage/ivoraige.cmd')
    await writeFile(launcher, portableLauncher.replaceAll('\r\n', '\n'))
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /differs from the portable launcher/)
    await writeFile(launcher, portableLauncher)
    const mcp = join(root, 'stage/app/src/mcp.mjs')
    await writeFile(mcp, '// stale MCP entry\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /embeds stale src\/mcp\.mjs/)
    await cp(join(root, 'src/mcp.mjs'), mcp)
    for (const file of ['app.js', 'app.css', 'index.html']) {
      const local = join(root, 'dist/web', file)
      const packaged = join(root, 'stage/app/dist/web', file)
      const original = await readFile(local)
      // An accurate ZIP checksum and a matching ignored output do not make
      // a modified bundle the product of the tagged build.
      await writeFile(local, 'modified browser asset')
      await writeFile(packaged, 'modified browser asset')
      await repack()
      await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), {
        message: 'Release ZIP differs from rebuilt dist/web/' + file,
      })
      assert.equal(await readFile(local, 'utf8'), 'modified browser asset')
      await writeFile(local, original)
      await writeFile(packaged, original)
    }
    const bridge = join(root, 'stage/app/tray/bridge.mjs')
    await rm(bridge)
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /missing app\/tray\/bridge\.mjs/)
    await writeFile(bridge, '// modified bridge\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /embeds stale tray\/bridge\.mjs/)
    await cp(join(root, 'tray/bridge.mjs'), bridge)
    const pipe = join(root, 'stage/app/src/host-windows-pipe.mjs')
    await writeFile(pipe, '// previous adapter\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /embeds stale src\/host-windows-pipe\.mjs/)
    await cp(join(root, 'src/host-windows-pipe.mjs'), pipe)
    for (const [file, message] of [
      ['app/src/host-obsolete.mjs', /unexpected shell file: app\/src\/host-obsolete\.mjs/],
      ['app/src/windows/HostPipe.cs', /unexpected shell file: app\/src\/windows\/HostPipe\.cs/],
      ['app/src/legacy.PS1', /unexpected shell file: app\/src\/legacy\.PS1/],
      ['app/tray/ivoraige-tray.exe', /unexpected shell file: app\/tray\/ivoraige-tray\.exe/],
      ['app/desktop/Cargo.toml', /unexpected shell file: app\/desktop(?:\/Cargo\.toml)?$/],
      ['app/scripts/build-windows-host.mjs', /unexpected shell file: app\/scripts\/build-windows-host\.mjs/],
    ]) {
      const path = join(root, 'stage', file)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, 'unexpected shell file')
      await repack()
      await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), message)
      if (file === 'app/desktop/Cargo.toml') await rm(dirname(path), { recursive: true })
      else await rm(path)
    }
    await repack()
    const pluginFile = join(root, 'stage/app/plugins/mineru/index.mjs')
    await rm(pluginFile)
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /missing app\/plugins\/mineru\/index\.mjs/)
    await writeFile(pluginFile, '// stale plugin\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /embeds stale plugins\/mineru\/index\.mjs/)
    await cp(join(root, 'plugins/mineru/index.mjs'), pluginFile)
    const cache = join(root, 'stage/app/plugins/mineru/__pycache__')
    await mkdir(cache)
    await writeFile(join(cache, 'runner.cpython-313.pyc'), 'unlisted local cache')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /unexpected portable plugin member: app\/plugins\/mineru\/__pycache__/)
    await rm(cache, { recursive: true })
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.4', evidencePath), /differs from package version/)
    const metadataPath = join(root, 'dist/web/release-info.json')
    await writeFile(metadataPath, JSON.stringify({ ...info, version: '9.9.9' }))
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /Bundled guide metadata differs/)
    await writeFile(metadataPath, JSON.stringify(info) + '\n')
    const pdf = join(root, 'dist/web/pdf-guide.html')
    const archivedPdf = join(root, 'stage/app/dist/web/pdf-guide.html')
    const originalPdf = await readFile(pdf)
    await writeFile(pdf, '<h1>stale generated guide</h1>')
    await cp(pdf, archivedPdf)
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /Generated pdf-guide\.html differs from source Markdown/)
    await writeFile(pdf, originalPdf)
    await writeFile(archivedPdf, originalPdf)
    await repack()
    assert.equal((await verifyCandidate(root, info.sourceCommit, evidencePath)).format, 'portable-folder-zip')
    const missingPrompt = join(root, 'stage/app/dist/web/prompt-library-guide.html')
    const originalPrompt = await readFile(missingPrompt)
    await rm(missingPrompt)
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /missing app\/dist\/web\/prompt-library-guide\.html/)
    await writeFile(missingPrompt, originalPrompt)
    const packagedHost = join(root, 'stage/app', hostGuide)
    const originalHost = await readFile(packagedHost)
    await writeFile(packagedHost, '# Stale host guide\n')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), { message: `Release ZIP embeds stale ${hostGuide}` })
    await writeFile(packagedHost, originalHost)
    await writeFile(archive, Buffer.concat([await readFile(archive), Buffer.from('tamper')]))
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /Artifact bytes differ/)
    await writeFile(join(root, 'stage/app/dist/web/release-info.json'), JSON.stringify({ ...info, version: '9.9.9' }))
    await rm(archive)
    run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-a', '-c', '-f', archive, '-C', join(root, 'stage'), '.'], root)
    let changed = await readFile(archive)
    await writeFile(evidencePath, JSON.stringify({ ...originalEvidence,
      bytes: changed.length, sha256: createHash('sha256').update(changed).digest('hex') }))
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /ZIP embeds stale or incorrect source metadata/)
    await writeFile(join(root, 'stage/app/dist/web/release-info.json'), JSON.stringify(info))
    await writeFile(join(root, 'stage/app/README.md'), '# Broken\n\n[missing](no-such-guide.md)\n')
    await rm(archive)
    run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-a', '-c', '-f', archive, '-C', join(root, 'stage'), '.'], root)
    changed = await readFile(archive)
    await writeFile(evidencePath, JSON.stringify({ ...originalEvidence,
      bytes: changed.length, sha256: createHash('sha256').update(changed).digest('hex') }))
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /Release ZIP embeds stale README.md/)
    await cp(join(root, 'README.md'), join(root, 'stage/app/README.md'))
    // The archive digest can be accurate while the package lacks a mandatory
    // dependency. Compare its bytes with the checked source as well.
    const selection = join(root, 'stage/app/src/host-artifacts.mjs')
    for (const missing of [true, false]) {
      if (missing) await rm(selection)
      else await writeFile(selection, '// outdated host assets\n')
      await rm(archive)
      run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-a', '-c', '-f', archive, '-C', join(root, 'stage'), '.'], root)
      changed = await readFile(archive)
      await writeFile(evidencePath, JSON.stringify({ ...originalEvidence,
        bytes: changed.length, sha256: createHash('sha256').update(changed).digest('hex') }))
      await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), missing
        ? /missing app\/src\/host-artifacts\.mjs/ : /embeds stale src\/host-artifacts\.mjs/)
    }
    await cp(join(root, 'src/host-artifacts.mjs'), selection)
    await rm(join(root, 'stage/runtime/node.exe'))
    await rm(archive)
    run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-a', '-c', '-f', archive, '-C', join(root, 'stage'), '.'], root)
    changed = await readFile(archive)
    await writeFile(evidencePath, JSON.stringify({ ...originalEvidence,
      bytes: changed.length, sha256: createHash('sha256').update(changed).digest('hex') }))
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /Release ZIP is missing runtime\/node.exe/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
