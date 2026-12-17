import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { buildRuntimePath, installRuntime, repo, requireWindows, run, wheelDirectory } from './pdf-runtime.mjs'

const { values } = parseArgs({
  options: {
    'runtime-dir': { type: 'string', default: 'evaluation/runs/pdf-build-runtime-0.1.0/.venv' },
    'pyinstaller-version': { type: 'string', default: '6.22.3' },
    'wheel-dir': { type: 'string', default: wheelDirectory },
  },
})
requireWindows()

const runtime = buildRuntimePath(values['runtime-dir'])
const python = join(runtime, 'Scripts', 'python.exe')
installRuntime(runtime, values['wheel-dir'], [`pyinstaller==${values['pyinstaller-version']}`])
run(python, [join(repo, 'scripts', 'build-pdf-component.py'), '--python', python])
