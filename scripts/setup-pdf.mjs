import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { exists, installRuntime, repo, requireWindows, run, wheelDirectory } from './pdf-runtime.mjs'

const { values } = parseArgs({
  options: {
    'runtime-dir': { type: 'string', default: 'evaluation/runs/pdf-runtime/.venv' },
    'wheel-dir': { type: 'string', default: wheelDirectory },
    'check-only': { type: 'boolean' },
  },
})
requireWindows()

const runtime = resolve(repo, values['runtime-dir'])
const python = join(runtime, 'Scripts', 'python.exe')
if (!values['check-only']) {
  installRuntime(runtime, values['wheel-dir'])
  const babeldoc = join(runtime, 'Scripts', 'babeldoc.exe')
  if (!exists(babeldoc)) throw new Error(`BabelDOC command missing: ${babeldoc}`)
  run(babeldoc, ['--warmup'])
}

if (!exists(python)) throw new Error(`PDF runtime missing: ${python}`)
const versions = run(python, ['-c', [
  'import sys, importlib.metadata as m, babeldoc._rust_il as b, pymupdf',
  'from PIL import Image',
  'print(sys.version_info.major, sys.version_info.minor, m.version("BabelDOC"), b.ivoraige_source_bridge_version, b.ivoraige_layout_fit_policy, b.ivoraige_underscore_line_policy, pymupdf.VersionBind, Image.__version__)',
].join('; ')], { capture: true }).trim()
if (versions !== '3 13 0.7.1+ivoraige.3 1 fit-box-v1 ascii-alnum-base-v1 1.26.7 13.0.0') {
  throw new Error(`Unexpected PDF runtime versions: ${versions}`)
}
console.log('Python 3.13 BabelDOC 0.7.1+ivoraige.3 (derived source bridge v1) PyMuPDF 1.26.7 Pillow 13.0.0')
const cache = join(homedir(), '.cache', 'babeldoc')
const required = ['models/doclayout_yolo_docstructbench_imgsz1024.onnx', 'fonts', 'cmap', 'tiktoken']
const missing = required.map(path => join(cache, path)).filter(path => !exists(path))
if (missing.length) throw new Error(`PDF assets missing: ${missing.join(', ')}`)
console.log(`BabelDOC assets ${cache}`)
console.log(`Sidecar command: "${python}" "${join(repo, 'sidecars', 'babeldoc', 'server.py')}"`)
