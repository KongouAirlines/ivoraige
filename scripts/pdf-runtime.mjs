import { spawnSync } from 'node:child_process'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repo = fileURLToPath(new URL('../', import.meta.url))
export const wheelDirectory = 'evaluation/runs/babeldoc-runtime-0.7.1/wheels'

export function exists(path) {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function throughExistingAncestors(path) {
  if (exists(path)) return realpathSync(path)
  return join(throughExistingAncestors(dirname(path)), relative(dirname(path), path))
}

function isInside(parent, path) {
  const remainder = relative(parent, path)
  return remainder && remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder)
}

export function buildRuntimePath(runtimeDir) {
  const runs = resolve(repo, 'evaluation/runs')
  const runtime = resolve(repo, runtimeDir)
  const actualRuns = throughExistingAncestors(runs)
  if (!isInside(runs, runtime) || !isInside(realpathSync(repo), actualRuns) ||
      !isInside(actualRuns, throughExistingAncestors(runtime))) {
    throw new Error(`Refusing Python build runtime outside evaluation/runs: ${runtime}`)
  }
  return runtime
}

export function requireWindows() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('This PDF runtime helper requires Windows x64.')
  }
}

export function run(command, args, { capture = false } = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8', windowsHide: true, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  })
  if (result.error?.code === 'ENOENT' && command === 'uv') {
    throw new Error('uv is required to prepare the pinned PDF runtime.')
  }
  if (result.error) throw result.error
  if (result.signal) throw new Error(`${command} stopped with signal ${result.signal}`)
  if (result.status !== 0) process.exit(result.status)
  return result.stdout
}

export function installRuntime(runtime, wheels, packages = []) {
  const python = join(runtime, 'Scripts', 'python.exe')
  const wheelPath = resolve(repo, wheels)
  if (!statSync(wheelPath, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('Build the derived BabelDOC 0.7.1+ivoraige.3 wheel first; see docs/plan/0.1.x/babeldoc-0.7.1.md')
  }
  if (!exists(python)) run('uv', ['venv', runtime, '--python', '3.13'])
  run('uv', ['pip', 'install', '--python', python, '--index-url', 'https://pypi.org/simple',
    '--find-links', wheelPath, '-r', join(repo, 'sidecars', 'babeldoc', 'requirements.lock'), ...packages])
}
