// SPDX-License-Identifier: MIT
// Called only after a user requests this installation. The adapter
// pins upstream inputs, never a user's Python, pip or model cache.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, statSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import lock from './windows-x64.lock.json' with { type: 'json' }

const run = promisify(execFile)
const inputs = [lock.python, ...lock.packages, ...lock.models]
export const downloadBytes = inputs.reduce((sum, file) => sum + file.size, 0)
const models = lock.engine.modelDirectory

function runtimeRequired(cause) {
  const error = new Error('Install or repair the Microsoft Visual C++ Redistributable (x64), then retry installing MinerU.', { cause })
  error.code = 'WINDOWS_VC_RUNTIME_REQUIRED'
  return error
}

async function download(file, path, fetcher, signal, advance) {
  await mkdir(dirname(path), { recursive: true })
  const response = await fetcher(file.url, { signal })
  if (!response.ok || !response.body || (response.url && !response.url.startsWith('https://'))) {
    await response.body?.cancel()
    throw new Error('Could not download ' + (file.filename ?? file.path) + ' (HTTP ' + response.status + ')')
  }
  const digest = createHash('sha256')
  let size = 0
  await pipeline(response.body, async function* (chunks) {
    for await (const chunk of chunks) {
      size += chunk.length
      if (size > file.size) throw new Error('Download exceeds the pinned size')
      digest.update(chunk)
      advance(chunk.length)
      yield chunk
    }
  }, createWriteStream(path, { flags: 'wx' }), { signal })
  if (size !== file.size || digest.digest('hex') !== file.sha256)
    throw new Error('Download integrity check failed for ' + (file.filename ?? file.path))
}

async function retrieve(downloads, home, fetcher, signal, onProgress) {
  const controller = new AbortController()
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const files = inputs.values()
  let received = 0, reported = 0
  const advance = count => {
    received += count
    if (received - reported >= 1024 * 1024 || received === downloadBytes) {
      reported = received
      onProgress({ phase: 'downloading', bytes: received, total: downloadBytes })
    }
  }
  async function worker() {
    for (const file of files) {
      combined.throwIfAborted()
      const path = file.filename ? join(downloads, file.filename) : join(home, 'models', models, file.path)
      await download(file, path, fetcher, combined, advance)
    }
  }
  const workers = Array.from({ length: 4 }, worker)
  try { await Promise.all(workers) }
  catch (error) {
    controller.abort()
    await Promise.allSettled(workers)
    throw error
  }
}

// The caller owns a private staging parent. Only the new child directory
// belongs to this operation. It may be relocated before the profile commits.
export async function prepareRuntime({ directory, signal, onProgress = () => {}, fetcher = fetch }) {
  if (process.platform + '-' + process.arch !== lock.platform)
    throw new Error('This MinerU package requires Windows x64')
  signal?.throwIfAborted()
  const root = resolve(directory)
  const downloads = join(root, 'downloads')
  const home = join(root, 'mineru-home')
  const python = join(root, 'python')
  const command = join(python, 'python.exe')
  const args = ['-I', '-B', '-X', 'utf8']
  await mkdir(root)
  try {
    const system32 = join(process.env.SystemRoot, 'System32')
    for (const file of ['MSVCP140.dll', 'MSVCP140_1.dll']) {
      if (!statSync(join(system32, file), { throwIfNoEntry: false })?.isFile()) throw runtimeRequired()
    }
    await retrieve(downloads, home, fetcher, signal, onProgress)
    signal?.throwIfAborted()
    onProgress({ phase: 'unpacking' })
    const env = { ...process.env, TEMP: downloads, TMP: downloads,
      IVORAIGE_PYTHON_ZIP: join(downloads, lock.python.filename), IVORAIGE_PYTHON_DIR: python }
    const options = { env, signal, windowsHide: true }
    const powershell = join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
      '[IO.Compression.ZipFile]::ExtractToDirectory($env:IVORAIGE_PYTHON_ZIP,$env:IVORAIGE_PYTHON_DIR)'], options)
    await run(command, [...args, join(import.meta.dirname, 'unpack-runtime.py'), downloads, root], options)
    signal?.throwIfAborted()
    try {
      await run(command, [...args, '-c', 'import onnxruntime'], options)
    } catch (error) {
      if (error.code === 1 && /^ImportError: DLL load failed while importing onnxruntime_pybind11_state:/m.test(error.stderr))
        throw runtimeRequired(error)
      throw error
    }
    await rm(downloads, { recursive: true, maxRetries: 3 })
    signal?.throwIfAborted()
    await writeFile(join(root, 'component.json'), JSON.stringify({
      id: 'mineru', version: lock.engine.mineru, protocolVersion: 1, platform: 'win32', arch: 'x64',
      command: 'python/python.exe', args, modelDirs: { mineru: 'mineru-home' },
    }) + '\n', { flag: 'wx' })
    return { command, args, modelDirs: { mineru: home } }
  } catch (error) {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}
