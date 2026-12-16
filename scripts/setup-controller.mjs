// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { manageSetup } from '../src/install-slots.mjs'

const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
try {
  const request = JSON.parse(await readFile(process.argv[2], 'utf8'))
  emit(await manageSetup(request, resolve(import.meta.dirname, '../..')))
} catch (error) {
  emit({ error: error.details?.reason ?? error.message, code: error.code })
  process.exitCode = 1
}
