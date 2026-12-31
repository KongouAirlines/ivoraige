import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url))
const windowsX64 = process.platform === 'win32' && process.arch === 'x64'

function invoke(script, args, cwd) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 60_000,
  })
  assert.ifError(result.error)
  return result
}

async function isolatedRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'ivoraige release tooling '))
  // Windows can briefly keep the extracted node.exe locked after the smoke process exits.
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

test('PDF helpers resolve paths from the source checkout and reject unsafe build directories before installing', { skip: !windowsX64 }, async t => {
  const root = await isolatedRoot(t)
  const repo = join(root, 'source checkout')
  const repoScripts = join(repo, 'scripts')
  await mkdir(repoScripts, { recursive: true })
  for (const file of ['pdf-runtime.mjs', 'setup-pdf.mjs', 'build-pdf-component.mjs']) {
    await copyFile(join(scripts, file), join(repoScripts, file))
  }
  const setup = join(repoScripts, 'setup-pdf.mjs')
  const build = join(repoScripts, 'build-pdf-component.mjs')
  const absent = invoke(setup, ['--check-only', '--runtime-dir', 'evaluation/runs/development runtime'], root)
  assert.equal(absent.status, 1)
  assert.ok(absent.stderr.includes(`PDF runtime missing: ${join(repo, 'evaluation', 'runs', 'development runtime', 'Scripts', 'python.exe')}`))
  assert.doesNotMatch(absent.stderr, /uv is required|Build the derived BabelDOC/)
  const outside = invoke(build, ['--runtime-dir', '../external source'], root)
  assert.equal(outside.status, 1)
  assert.match(outside.stderr, /Refusing Python build runtime outside evaluation\/runs/)
  const inside = invoke(build, ['--wheel-dir', 'missing wheels'], root)
  assert.equal(inside.status, 1)
  assert.match(inside.stderr, /Build the derived BabelDOC/)

  await t.test('build runtime cannot escape the checkout through a junction', async t => {
    const runs = join(repo, 'evaluation', 'runs')
    await mkdir(runs, { recursive: true })
    try {
      await symlink(root, join(runs, 'outside junction'), 'junction')
    } catch (error) {
      if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Directory junctions are unavailable')
      throw error
    }
    const linked = invoke(build, ['--runtime-dir', 'evaluation/runs/outside junction/runtime'], root)
    assert.equal(linked.status, 1)
    assert.match(linked.stderr, /Refusing Python build runtime outside evaluation\/runs/)
  })
})

// The runner only reads its input ZIP. Keep independent smoke files, work
// directories and evidence, but compress the current Node executable once.
let zipRoot
after(async () => {
  if (zipRoot) await rm(zipRoot, { recursive: true, force: true })
})
async function shareFixtureZip(input) {
  const filename = 'ivoraige-fixture-win32-x64.zip'
  if (!zipRoot) {
    zipRoot = await mkdtemp(join(tmpdir(), 'ivoraige-release-zip-'))
    const stage = join(zipRoot, 'archive fixture')
    await mkdir(join(stage, 'runtime'), { recursive: true })
    await copyFile(process.execPath, join(stage, 'runtime', 'node.exe'))
    const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
    const result = spawnSync(tar, ['-acf', join(zipRoot, filename), '-C', stage, '.'], {
      encoding: 'utf8', windowsHide: true, timeout: 30_000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
  }
  await link(join(zipRoot, filename), join(input, filename))
}

test('Sandbox runner extracts a ZIP, forwards paths and retains smoke evidence on exit 0 and failure', { skip: !windowsX64 }, async t => {
  const root = await isolatedRoot(t)
  const input = join(root, 'mapped input')
  await mkdir(input)
  await shareFixtureZip(input)
  await copyFile(join(scripts, 'smoke-package-process.mjs'), join(input, 'smoke-package-process.mjs'))
  await writeFile(join(input, 'components-manifest.json'), '{}')
  await writeFile(join(input, 'fixture.pdf'), 'original fixture bytes')
  await writeFile(join(input, 'smoke-distribution.mjs'), `
    import assert from 'node:assert/strict'
    import { mkdir, readFile, writeFile } from 'node:fs/promises'
    import { join } from 'node:path'
    const [packageDirectory, work, manifest, fixture] = process.argv.slice(2)
    assert.equal(process.cwd(), packageDirectory)
    if (work.endsWith('core success')) {
      assert.deepEqual(process.argv.slice(2), [packageDirectory, work])
    } else {
      assert.equal(await readFile(manifest, 'utf8'), '{}')
      assert.equal(await readFile(fixture, 'utf8'), 'original fixture bytes')
    }
    const passed = work.endsWith('success')
    const evidence = { passed, checks: [{ name: 'fixture-check' }] }
    if (!passed) evidence.error = { message: 'fixture failure' }
    const downloads = join(work, 'downloads')
    await mkdir(downloads, { recursive: true })
    await writeFile(join(downloads, 'result.txt'), 'exported artifact')
    await writeFile(join(work, 'evidence.json'), JSON.stringify(evidence))
    console.log('stdout output')
    console.error('stderr output')
    process.exitCode = passed ? 0 : 7
  `)
  for (const { label, passed, smokeExitCode, coreOnly } of [
    { label: 'success', passed: true, smokeExitCode: 0 },
    { label: 'failure', passed: false, smokeExitCode: 7 },
    { label: 'core success', passed: true, smokeExitCode: 0, coreOnly: true },
  ]) {
    const results = join(root, `results ${label}`)
    const pkg = join(root, `package ${label}`)
    const work = join(root, `work ${label}`)
    const args = ['--input-dir', input, '--results-dir', results, '--package-dir', pkg, '--work-dir', work]
    if (coreOnly) args.push('--core-only')
    const result = invoke(join(scripts, 'run-sandbox-acceptance.mjs'), args, root)
    assert.equal(result.status, passed ? 0 : 1, result.stderr)
    const read = name => readFile(join(results, name), 'utf8')
    const report = JSON.parse(await read('report.json'))
    const environment = JSON.parse(await read('environment.json'))
    assert.equal(environment.bootstrapNode.version, process.version)
    assert.ok(environment.powershell || environment.toolQueryError)
    assert.equal(report.scope, coreOnly ? 'core-only' : 'core-and-pdf')
    assert.equal(report.passed, passed)
    assert.equal(report.failedAtStage, passed ? null : 'running-smoke')
    assert.equal(report.smokeExitCode, smokeExitCode)
    assert.equal(report.evidencePassed, passed)
    assert.deepEqual(report.checks, ['fixture-check'])
    assert.equal((await read('exit-code.txt')).trim(), String(smokeExitCode))
    assert.equal((await read('smoke.stdout.log')).trim(), 'stdout output')
    assert.equal((await read('smoke.stderr.log')).trim(), 'stderr output')
    assert.equal(JSON.parse(await read('evidence.json')).passed, passed)
    assert.equal(await read('downloads/result.txt'), 'exported artifact')
  }
})

test('Sandbox runner preflights and loads the real smoke script from isolated input', { skip: !windowsX64 }, async t => {
  const root = await isolatedRoot(t)
  const input = join(root, 'mapped input')
  const packageDirectory = join(root, 'package')
  const work = join(root, 'work')
  const manifest = join(input, 'components-manifest.json')
  const smoke = join(input, 'smoke-distribution.mjs')
  const runner = join(input, 'run-sandbox-acceptance.mjs')
  await mkdir(input)
  await shareFixtureZip(input)
  await copyFile(join(scripts, 'smoke-distribution.mjs'), smoke)
  await copyFile(join(scripts, 'run-sandbox-acceptance.mjs'), runner)

  const direct = invoke(smoke, [packageDirectory, work], root)
  assert.equal(direct.status, 1)
  assert.match(direct.stderr, /ERR_MODULE_NOT_FOUND/)
  assert.match(direct.stderr, /smoke-package-process\.mjs/)

  const args = ['--input-dir', input, '--package-dir', packageDirectory, '--work-dir', work]
  const missingResults = join(root, 'missing results')
  const missing = invoke(runner, [...args, '--results-dir', missingResults, '--core-only'], root)
  assert.equal(missing.status, 1, missing.stderr)
  const missingReport = JSON.parse(await readFile(join(missingResults, 'report.json'), 'utf8'))
  assert.equal(missingReport.failedAtStage, 'locating-package')
  assert.equal(missingReport.scope, 'core-only')
  assert.equal(missingReport.smokeExitCode, -1)
  assert.equal(missingReport.error, `Missing ${join(input, 'smoke-package-process.mjs')}`)

  await copyFile(join(scripts, 'smoke-package-process.mjs'), join(input, 'smoke-package-process.mjs'))

  const defaultResults = join(root, 'default results')
  const required = invoke(runner, [...args, '--results-dir', defaultResults], root)
  assert.equal(required.status, 1, required.stderr)
  const requiredReport = JSON.parse(await readFile(join(defaultResults, 'report.json'), 'utf8'))
  assert.equal(requiredReport.scope, 'core-and-pdf')
  assert.equal(requiredReport.failedAtStage, 'locating-package')
  assert.equal(requiredReport.smokeExitCode, -1)
  assert.equal(requiredReport.error, `Missing ${manifest}`)

  const completeResults = join(root, 'complete results')
  const complete = invoke(runner, [...args, '--results-dir', completeResults, '--core-only'], root)
  assert.equal(complete.status, 1, complete.stderr)
  const completeReport = JSON.parse(await readFile(join(completeResults, 'report.json'), 'utf8'))
  assert.equal(completeReport.scope, 'core-only')
  assert.equal(completeReport.failedAtStage, 'running-smoke')
  assert.equal(completeReport.smokeExitCode, 1)
  // The fixture ZIP only contains Node, so the real smoke stops at its first
  // application-file check after its module graph loads successfully.
  const stderr = await readFile(join(completeResults, 'smoke.stderr.log'), 'utf8')
  assert.ok(stderr.includes(`Packaged file is missing: ${join(packageDirectory, 'app', 'src', 'launch.mjs')}`))
})

test('Sandbox runner retains extraction failures and ignores evidence from a non-fresh work directory', { skip: !windowsX64 }, async t => {
  const root = await isolatedRoot(t)
  const input = join(root, 'input')
  const packageDirectory = join(root, 'package')
  const work = join(root, 'work')
  const results = join(root, 'results')
  await mkdir(input)
  await writeFile(join(input, 'ivoraige-corrupt-win32-x64.zip'), 'invalid ZIP')
  await writeFile(join(input, 'components-manifest.json'), '{}')
  await writeFile(join(input, 'smoke-distribution.mjs'), 'throw new Error("Must not run")')
  await copyFile(join(scripts, 'smoke-package-process.mjs'), join(input, 'smoke-package-process.mjs'))
  const script = join(scripts, 'run-sandbox-acceptance.mjs')
  const args = ['--input-dir', input, '--package-dir', packageDirectory, '--work-dir', work]
  const extraction = invoke(script, [...args, '--results-dir', results], root)
  assert.equal(extraction.status, 1, extraction.stderr)
  const report = JSON.parse(await readFile(join(results, 'report.json'), 'utf8'))
  assert.equal(report.failedAtStage, 'extracting-package')
  assert.equal(report.smokeExitCode, -1)
  assert.match(await readFile(join(results, 'failure.txt'), 'utf8'), /ZIP extraction failed/)

  await mkdir(work)
  await writeFile(join(work, 'evidence.json'), '{ "passed": true }')
  const later = join(root, 'later results')
  const reused = invoke(script, [
    ...args.slice(0, 2), '--package-dir', join(root, 'fresh package'), ...args.slice(-2),
    '--results-dir', later,
  ], root)
  assert.equal(reused.status, 1, reused.stderr)
  const freshReport = JSON.parse(await readFile(join(later, 'report.json'), 'utf8'))
  assert.equal(freshReport.failedAtStage, 'locating-package')
  assert.match(freshReport.error, /Work directory must be fresh/)
  await assert.rejects(readFile(join(later, 'evidence.json')), { code: 'ENOENT' })
})
