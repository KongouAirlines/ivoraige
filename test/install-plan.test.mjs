// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import { choices, essentials, planInstallation } from '../src/install-plan.mjs'

const source = (names, version = '0.1.0') =>
  Object.fromEntries(names.map(name => [name, { version, bytes: 10 }]))

test('offline choices require all essentials and do not imply Web or a PDF adapter', () => {
  const local = source([...essentials, 'core'])
  assert.deepEqual(choices({ local }).map(row => row.variant), ['core'])
  assert.equal(planInstallation({ local, variant: 'core', mineru: true }), null)
  assert.deepEqual(choices({ local: source(['web', 'desktop']) }), [])
  assert.deepEqual(planInstallation({ local, variant: 'core' }).files.map(item => item.name),
    [...essentials, 'core'])
})

test('local choices precede network extras, with independent MCP and adapter selection', () => {
  const local = source([...essentials, 'web'])
  const remote = source(['core', 'desktop', 'mineru'])
  const rows = choices({ local, remote })
  assert.deepEqual(rows.map(row => row.variant), ['web', 'core', 'desktop'])
  assert.equal(rows[0].download, 0)
  assert.equal(rows[0].mineru.download, 10)
  const plan = planInstallation({ local, remote, variant: 'desktop', mineru: true, mcp: false })
  assert.equal(plan.download, 20)
  assert.equal(plan.mcp, false)
  assert.deepEqual(plan.files.filter(item => item.source === 'remote').map(item => item.name),
    ['desktop', 'mineru'])
})

test('a mixed source selection must belong to a single release', () => {
  const local = source([...essentials, 'desktop'])
  const remote = source(['mineru', 'web'], '0.1.1')
  assert.deepEqual(choices({ local, remote }).map(item => item.variant), ['desktop'])
  assert.equal(planInstallation({ local, remote, variant: 'desktop', mineru: true }), null)
  Object.assign(remote, source([...essentials, 'desktop'], '0.1.1'))
  assert.equal(planInstallation({ local, remote, variant: 'desktop' }).version, '0.1.0')
  const plan = planInstallation({ local, remote, variant: 'desktop', mineru: true })
  assert.equal(plan.version, '0.1.1')
  assert.ok(plan.files.every(item => item.source === 'remote'))
})

for (const platform of ['linux', 'darwin']) {
  test(platform + ' selection and repair accept platform-provided prerequisites', () => {
    // Logical IDs only. No assertion about the name of a shipped native binary.
    const required = ['runtime', 'tray']
    const local = source(['runtime', 'web'])
    const remote = source(['tray'])
    assert.equal(choices({ local, required }).length, 0)
    const plan = planInstallation({ local, remote, required, variant: 'web', mcp: true })
    assert.deepEqual(plan.files.map(item => item.name), ['runtime', 'tray', 'web'])
    assert.equal(plan.download, 10)
    assert.equal(plan.mcp, true)
  })
}
