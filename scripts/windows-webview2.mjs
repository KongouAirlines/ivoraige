import { resolve } from 'node:path'
import { digestFile } from './release-signing.mjs'
import installers from './windows-webview2.json' with { type: 'json' }

// Pin the Microsoft-signed installers at intake. These versions identify the
// setup executables, not the Evergreen Runtime that Microsoft updates later.
export async function webView2Input(directory, kind) {
  if (kind !== 'standalone' && kind !== 'bootstrapper') throw new Error('Unknown WebView2 installer kind')
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('WebView2 input directory required')
  const { file, bytes, sha256, version } = installers[kind]
  const path = resolve(directory, file)
  const actual = await digestFile(path)
  if (actual.bytes !== bytes || actual.sha256 !== sha256) {
    throw new Error('WebView2 installer differs from the pinned input: ' + file)
  }
  return { path, asset: { file, bytes, sha256, kind, version } }
}
