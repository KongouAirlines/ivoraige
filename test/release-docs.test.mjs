import './fixtures/host-test-env.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, cp } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildWebGuides, copyUserDocs, guideDir, guideFiles, guideHtml, licenseNames, releaseInfo, rootNames, validateWebGuideLinks } from '../scripts/release-docs.mjs'
import { verifyCandidate, verifyRelease } from '../scripts/verify-release.mjs'
import { stageNpmPackage } from '../scripts/pack-npm.mjs'
import { stagePluginTool } from '../scripts/portable-plugins.mjs'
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
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`)
}
async function fixture(root) {
  await mkdir(join(root, guideDir), { recursive: true })
  await cp(new URL('../bundles/ivoraige-model-settings', import.meta.url), join(root, 'bundles/ivoraige-model-settings'), { recursive: true })
  await mkdir(join(root, 'docs/assets/0.1.0'), { recursive: true })
  await writeFile(join(root, 'docs/assets/0.1.0/workbench.jpg'), 'test image')
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'ivoraige', version: '1.2.3', private: true, type: 'module', bin: bins, dependencies: {},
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
  await mkdir(join(root, 'plugins/mineru'), { recursive: true })
  await writeFile(join(root, 'plugins/mineru/package.json'), '{}')
  await writeFile(join(root, 'scripts/build.mjs'), `import { mkdir, writeFile } from 'node:fs/promises'
await mkdir('dist', { recursive: true })
for (const name of ['dsh.mjs', 'DSH-LICENSE.txt', 'THIRD_PARTY_LICENSES.txt'])
  await writeFile('dist/' + name, 'fixture build: ' + name + '\\n')
`)
  // Keep the same relative imports as build-web, including its asset list.
  // Only the guide renderer uses the test checkout's installed dependencies.
  for (const name of ['release-web-output.mjs', 'web-client-build.mjs'])
    await cp(join(import.meta.dirname, '../scripts', name), join(root, 'scripts', name))
  await writeFile(join(root, 'scripts/release-docs.mjs'),
    `export { buildWebGuides } from ${JSON.stringify(new URL('../scripts/release-docs.mjs', import.meta.url).href)}\n`)
  await writeFile(join(root, 'scripts/build-web.mjs'), `import { mkdir, writeFile } from 'node:fs/promises'
import './web-client-build.mjs'
import './release-web-output.mjs'
import { buildWebGuides } from './release-docs.mjs'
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
  run('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'], root)
  run('git', ['tag', 'v1.2.3'], root)
}
async function archiveFixture(root) {
  const info = await releaseInfo(root)
  run(process.execPath, ['scripts/build-web.mjs'], root)
  const stage = join(root, 'stage')
  await mkdir(join(stage, 'app/dist'), { recursive: true })
  await copyUserDocs(root, join(stage, 'app'))
  await cp(join(root, 'dist/web'), join(stage, 'app/dist/web'), { recursive: true })
  // Placeholder files test archive validation only; they are not executable Windows evidence.
  for (const name of ['runtime/node.exe', 'runtime/NODE-LICENSE.txt',
    'app/dist/dsh.mjs', 'app/src/bundles/catalog.generated.json', 'app/dist/host/win32-x64/ivoraige.node']) {
    await mkdir(join(stage, name, '..'), { recursive: true })
    await writeFile(join(stage, name), 'fixture')
  }
  await writeFile(join(stage, 'ivoraige.cmd'), portableLauncher)
  await cp(join(root, 'src'), join(stage, 'app/src'), { recursive: true })
  await stagePluginTool(join(stage, 'app'))
  for (const name of shellLauncherFiles()) {
    const file = join(stage, 'app', name)
    await mkdir(dirname(file), { recursive: true })
    await cp(join(root, name), file)
  }
  await cp(join(root, 'package.json'), join(stage, 'app/package.json'))
  const archive = join(root, 'archive.zip')
  const evidencePath = join(root, 'build-evidence.json')
  async function pack() {
    await rm(archive, { force: true })
    run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-acf', archive, '-C', stage, '.'], root)
    const bytes = await readFile(archive)
    await writeFile(evidencePath, JSON.stringify({ format: 'portable-folder-zip', version: info.version, source: info,
      nativeHostSha256: createHash('sha256').update('fixture').digest('hex'),
      output: archive, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }))
  }
  return { info, archive, evidencePath, stage, pack }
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

test('the npm manifest and release renderer ship the same guides', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const guides = guideFiles.map(({ source }) => source)
  assert.ok(guides.includes(hostGuide) && guides.includes(promptGuide))
  assert.equal(new Set(guideFiles.map(({ html }) => html)).size, guides.length)
  assert.deepEqual(manifest.files.filter(name => /^docs\/plan\/[^/]+\/[^/]+\.md$/.test(name)).sort(), guides.toSorted())
})

test('npm release validation binds actual tarball files to the clean tagged source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige-npm-release-fixture-'))
  try {
    await fixture(root)
    const info = await releaseInfo(root)
    run(process.execPath, ['scripts/build.mjs'], root)
    run(process.execPath, ['scripts/build-web.mjs'], root)
    const stage = join(root, 'stage/package')
    await stageNpmPackage(root, stage)
    const manifest = async directory => JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
    assert.equal((await manifest(stage)).private, true)
    assert.deepEqual((await manifest(stage)).bundleDependencies, ['ivoraige-model-settings'])
    assert.deepEqual((await readdir(join(stage, 'scripts'))).sort(),
      shellLauncherFiles().filter(name => name.startsWith('scripts/')).map(name => name.slice('scripts/'.length)).sort())
    assert.deepEqual(await readdir(join(stage, 'tray')), ['bridge.mjs'])
    assert.ok(!(await readdir(stage)).includes('plugins'))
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
    await assert.rejects(verifyCandidate(root, '0'.repeat(40), evidencePath), /differs from the source checkout/)
    await assert.rejects(verifyRelease(root, 'v1.2.4', evidencePath), /differs from package version/)

    // The same ignored output in the workspace and tarball cannot certify itself.
    const bundle = 'dist/web/app.js'
    for (const directory of [root, stage]) await writeFile(join(directory, bundle), 'stale browser bundle')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /differs from release source\/build: dist\/web\/app.js/)
    await cp(join(root, bundle), join(stage, bundle))
    await writeFile(join(stage, 'unexpected-secret.txt'), 'fixture only')
    await repack()
    await assert.rejects(verifyRelease(root, 'v1.2.3', evidencePath), /unexpected files: unexpected-secret.txt/)
    await rm(join(stage, 'unexpected-secret.txt'))

    await stageNpmPackage(root, stage, { registry: true })
    assert.equal((await manifest(root)).private, true)
    assert.equal((await manifest(stage)).private, undefined)
    assert.equal((await manifest(stage)).version, info.version)
    await repack(true)
    const candidate = await verifyCandidate(root, info.sourceCommit, evidencePath)
    assert.equal(candidate.scope, 'build-candidate')
    assert.equal(candidate.tag, undefined)

    const source = await manifest(root)
    source.files.push('scripts/')
    await writeFile(join(root, 'package.json'), JSON.stringify(source))
    await assert.rejects(stageNpmPackage(root, stage, { registry: true }), /clean source checkout/)
    await assert.rejects(stageNpmPackage(root, stage), /allowlist includes an unexpected shell file/)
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

test('portable ZIP binds launchers, licenses and the isolated Web build to the tagged source',
  { skip: !['win32', 'darwin'].includes(process.platform) }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'ivoraige-release-fixture-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    await fixture(root)
    const { info, archive, evidencePath, stage, pack } = await archiveFixture(root)
    const verify = () => verifyRelease(root, 'v1.2.3', evidencePath)
    await pack()
    assert.equal((await verify()).sourceCommit, info.sourceCommit)
    const evidence = JSON.parse(await readFile(evidencePath, 'utf8'))
    await writeFile(evidencePath, JSON.stringify({ ...evidence, nativeHostSha256: '0'.repeat(64) }))
    await assert.rejects(verify(), /host binding differs from build evidence/)
    await writeFile(evidencePath, JSON.stringify(evidence))
    await writeFile(archive, 'tamper', { flag: 'a' })
    await assert.rejects(verify(), /Artifact bytes differ/)

    // Each negative archive has an accurate new digest. The verifier must
    // still reject incomplete or stale content, including a modified local dist.
    for (const [file, bytes, reason] of [
      ['runtime/node.exe', null, /missing runtime\/node\.exe/],
      ['app/tray/ivoraige-tray.exe', 'unlisted', /unexpected shell file/],
      ['ivoraige.cmd', portableLauncher.replaceAll('\r\n', '\n'), /differs from the portable launcher/],
      ['app/COPYING.LESSER', 'wrong license', /embeds stale COPYING\.LESSER/],
      ['app/tray/bridge.mjs', 'old bridge', /embeds stale tray\/bridge\.mjs/],
    ]) {
      const path = join(stage, file)
      const old = await readFile(path).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (bytes === null) await rm(path)
      else await writeFile(path, bytes)
      await pack()
      await assert.rejects(verify(), reason)
      if (old) await writeFile(path, old)
      else await rm(path)
    }
    const file = 'dist/web/app.js'
    for (const dir of [root, join(stage, 'app')]) await writeFile(join(dir, file), 'different browser asset')
    await pack()
    await assert.rejects(verify(), /differs from rebuilt dist\/web\/app\.js/)
    assert.equal(await readFile(join(root, file), 'utf8'), 'different browser asset')
  })
