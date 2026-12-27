# P05 controlled source-package delivery

This page covers plugin development and recovery. For application installation use the [installation guide](../0.1.0/installation-guide.md). See the [Windows package exercise](evidence/windows-plugin-delivery.md) for the files tested with the bundled runtime.

## Runtime and upstream contract

The [host contract](../../../src/plugin-install.mjs) checks the host API and [pinned DSH revision](../../../scripts/setup-dsh.mjs). Keep the package entry relative to its package directory, for example `./index.mjs`. A plugin uses the host's AppBoot, Cordis and DSH runtime. The independent adapter package carries its own adapter code and no second host runtime. See the [BabelDOC manifest](../../../plugins/babeldoc/package.json).

The [adapter boundary](../../../src/adapter-error.mjs) normalizes declared plugin errors with a known public code and a nonempty message. Unexpected failures remain internal. Installed packages run trusted code. Packaging and validation do not sandbox a plugin.

## Transaction and lifecycle

1. [Delivery preparation](../../../src/plugin-delivery.mjs) accepts a local manifest, a self-contained TAR or a configured release. It stages the selected resources, verifies the adapter and checks runtime protocol compatibility. Preparation can run while a profile is in use. Discard staged resources if the request is cancelled.
2. Stop every host that uses the profile before applying a change. [Profile ownership and recovery](../../../src/plugin-profile.mjs) protect the manifest, lockfile, workspace configuration, user patch and dependencies. A second check catches a changed selection before activation.
3. The host runs DSH's package operations with offline pnpm. A fresh process checks activation so a cached import cannot hide a broken entry or missing injection. An interrupted change restores a complete snapshot. Preserve a pending journal if a worker is still alive.
4. A profile can serve multiple document stores. Removing a plugin leaves credentials, records, managed originals and frozen results in place. Restoring a package snapshot can replace later plugin configuration edits. It never restores an earlier database.

The developer command `node src/plugin-install.mjs list PROFILE` inspects profile dependencies. Run `node src/plugin-install.mjs recover PROFILE` only on a stopped profile with an interrupted operation. Replace `PROFILE` with the settings directory. The low-level install command takes a package directory. TAR delivery uses the preparation API above.

## Local source package example

Use a trusted self-contained directory. The installer does not fetch package dependencies or run install scripts. `npm ci` supplies pnpm for a source checkout. When using the standalone npm package, put pnpm 11.25.0 on PATH and use its local `ivoraige-plugins` command.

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
