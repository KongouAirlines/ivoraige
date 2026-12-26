import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildRuntimePath, installRuntime, repo, requireWindows, run, wheelDirectory } from './pdf-runtime.mjs'

const { values } = parseArgs({
  options: {
    'runtime-dir': { type: 'string', default: 'evaluation/runs/pdf-build-runtime-0.1.0/.venv' },
    'pyinstaller-version': { type: 'string', default: '6.22.3' },
    'assets-dir': { type: 'string' },
    'wheel-dir': { type: 'string', default: wheelDirectory },
  },
})
requireWindows()

const runtime = buildRuntimePath(values['runtime-dir'])
const python = join(runtime, 'Scripts', 'python.exe')
const wheels = resolve(repo, values['wheel-dir'])
installRuntime(runtime, wheels, ['--reinstall-package', 'babeldoc', `pyinstaller==${values['pyinstaller-version']}`])
const args = [join(repo, 'scripts', 'build-pdf-component.py'), '--python', python, '--wheel-dir', wheels]
if (values['assets-dir'] !== undefined) args.push('--assets-dir', resolve(repo, values['assets-dir']))
run(python, args)
