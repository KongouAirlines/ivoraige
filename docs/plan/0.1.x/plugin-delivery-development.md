# P05 controlled source-package delivery

This page covers plugin development and recovery. For application installation use the [installation guide](../0.1.0/installation-guide.md). See the [Windows package exercise](evidence/windows-plugin-delivery.md) for the files tested with the bundled runtime.

## Runtime and upstream contract

The [host contract](../../../src/plugin-install.mjs) checks the host API and [pinned DSH revision](../../../scripts/setup-dsh.mjs). Keep the package entry relative to its package directory, for example `./index.mjs`. A plugin uses the host's AppBoot, Cordis and DSH runtime. The independent adapter package carries its own adapter code and no second host runtime. See the [BabelDOC manifest](../../../plugins/babeldoc/package.json).

The [adapter boundary](../../../src/adapter-error.mjs) normalizes declared plugin errors with a known public code and a nonempty message. Unexpected failures remain internal. Installed packages run trusted code. Packaging and validation do not sandbox a plugin.

## Optional official downloads

For `v0.1.1`, [build-release.mjs](../../../scripts/build-release.mjs) generates `attachments/ivoraige-mineru-adapter-0.1.0.tar.gz` from the [MinerU package](../../../plugins/mineru/package.json). The application catalog records that file's size and SHA-256. Ship the attachment under the application tag and leave `--plugin-manifest` unset. The plugin package has its own version. Its 4.5.8 engine uses DocVortex 0.11.5, the Windows ML build of ONNX Runtime on CPU, and a single [model lock](../../../plugins/mineru/windows-x64.lock.json) for Basic and Flash. Regenerate the catalog and ship the matching adapter together when the bridge or lock changes. Users review the download size, terms and origins before the installer fetches the locked runtime and models from upstream. The [distribution assessment](pdf-distribution-closure.md) covers the license limits.

### Releases with a complete component manifest

Pass `--plugin-manifest FILE` to [build-release.mjs](../../../scripts/build-release.mjs) or [build-distribution.mjs](../../../scripts/build-distribution.mjs) to select one compatible Windows x64 plugin manifest. Use the exact `components-manifest.json` from [build-plugin-delivery.mjs](../../../scripts/build-plugin-delivery.mjs). The staged application records its SHA-256 and the application's release tag, for example `v0.1.0`. The source checkout and npm package keep their original metadata.

Only use this option for a release that will provide the manifest and its adapter, engine and assets under the same tag in the official repository. The offline TAR remains a separate option. The installer does not preinstall a plugin. Listing plugins makes no network request. When the user requests a download, the host checks the manifest digest before retrieving the three archives. A different `--plugin-release` cannot override this source.

## Transaction and lifecycle

1. The [plugin page](../../../web/plugin-change.jsx) and `ivoraige plugins` share `pluginList` and `pluginChange`. The owner can upload a TAR up to 2 GiB, or use a configured GitHub release. Local paths and sibling archives are CLI-only. [Preparation](../../../src/plugin-delivery.mjs) checks package contents and compatibility within the existing job quota. A completed job with `restartRequired` is still pending.
2. After tasks and storage close, the host releases its profile read lease while retaining the store lease. The writer in [profile recovery](../../../src/plugin-profile.mjs) refuses concurrent use or a changed selection. A [receipt](../../../src/plugin-receipt.mjs) carries a failure code or an interruption notice into the next session. It cannot replay an install.
3. DSH changes the profile with offline pnpm. A fresh process checks the selected adapter, engine handshake, resource configuration and PDF import and replay capabilities before commit. Failure restores the previous profile. The resident host verifies the active engine once at startup and closes the probe. A one-shot `plugins list` does the same. Other commands skip this startup probe.
4. A profile can serve multiple document stores. Removing a plugin leaves credentials, records, managed originals and frozen results in place. Restoring a package snapshot can replace later plugin configuration edits. It never restores an earlier database.

The application ships [its settings template](../../../bundles/ivoraige-model-settings/cordis.patch.yml) as an npm bundled dependency and stages it in the same location in Windows builds. DSH resolves the original package name from the program directory. An older profile-local copy is left intact for rollback. Configuration patches, credentials and plugin choices remain in the profile. The Markdown source template is resolved relative to the installed application. Both use the same AppBoot loader and settings editor.

The developer command `node src/plugin-install.mjs list PROFILE` inspects profile dependencies. Run `node src/plugin-install.mjs recover PROFILE` only on a stopped profile with an interrupted operation. Replace `PROFILE` with the settings directory. The low-level install command takes a package directory. For a prepared TAR, use the [application commands](../0.1.0/installation-guide.md#可选-pdf).

## Local source package example

Use a trusted self-contained directory. The installer does not fetch package dependencies or run install scripts. `npm ci` supplies pnpm for a source checkout. When using the standalone npm package, put pnpm 11.29.1 on PATH and use its local `ivoraige-plugins` command.

This POSIX shell example assumes a prepared MinerU environment. The repository includes the bridge, which needs a separate engine, Python environment and model resources. Stop all hosts that share the profile. Substitute the real absolute paths for your settings, store, runtime data and interpreter.


```sh
node src/plugin-install.mjs install /absolute/data/settings ./plugins/mineru '{"storePath":"/absolute/data/store.sqlite","config":{"directory":"/absolute/mineru-data","command":"/absolute/python"}}'
node src/plugin-install.mjs list /absolute/data/settings
```

Restart the host to activate the package. The `disable`, `enable` and `remove` commands take the profile directory and package name `@ivoraige/mineru-source`. When enabling it again, supply the same `storePath` as for installation. Disablement preserves configuration. Removal retains documents and credentials.

If validation is interrupted, wait for its worker to exit before running `recover`. The `rollback` command can restore the last package snapshot, subject to conflicts with subsequent configuration edits. Keep the journal and lock files intact. Rebuilding a saved PDF requires the matching plugin, engine and resources.

## Validation and remaining gates

After the [development setup](../0.1.0/development-guide.md), run the [profile tests](../../../test/plugin-install.test.mjs) and [delivery tests](../../../test/plugin-delivery.test.mjs). Use `npm run smoke:package` for a separate install and reinstall of the packaged entry. Check [engine redistribution](pdf-distribution-closure.md) and the [product matrix](validation/desktop.md#windows-product) against the files to be shipped.

The [initial profile test record](evidence/plugin-profile-0.1.x.md) preserves the original runtime versions, failures and recovery checks.
