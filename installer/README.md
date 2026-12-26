# Windows installation preview

Build on Windows x64 with the repository's Node and MSVC toolchains, a Rust toolchain with Cargo (tested with 1.100.1), and the normal development dependencies. Use a private test directory as TEMP and TMP. Use a separate interactive session for the last three checks in the first block. They briefly display setup and real tray icons. The startup probe writes a volatile HKCU preference key for a fresh randomized test domain and removes it on normal exit. It does not register a login item.

```powershell
npm run build
node scripts/build-windows-host.mjs --tray
node scripts/build-windows-host.mjs --setup-startup-test
node scripts/build-windows-host.mjs --tray-driver
node scripts/build-distribution.mjs
cargo build --locked --release --manifest-path desktop/Cargo.toml
node scripts/build-setup.mjs desktop/target/release/ivoraige-desktop.exe C:\path\to\another-supported\node.exe
node test/native/setup-kit.mjs "PATH_PRINTED_AFTER_READY" --ui --startup
node test/native/setup-scope.mjs "PATH_PRINTED_AFTER_READY"
node test/native/managed-install.mjs --menu
```

Omit both optional paths for core and Web only. The second path enables extra fixtures for switching the runtime and rejecting a signed invalid runtime. Use a trusted, compatible Windows x64 binary. Never distribute the fixtures. The first path must point at the desktop built from the same checkout.

For headless checks, run the following after building a desktop kit. Cargo uses a Slint software window in memory. The real-media test installs from the kit in a temporary directory and reads the installed maintenance entry's catalog through `--request`. The legacy CLI test skips the tray and checks the selected Web variant across two boots. Use a separate interactive session for the window, tray menu and startup probes above.

```powershell
$env:IVORAIGE_TEST_KIT = "PATH_PRINTED_AFTER_READY"
cargo test --locked --release --manifest-path installer/Cargo.toml -- --include-ignored --nocapture
node test/native/managed-install.mjs --headless
```

The kit builder runs MSVC x64 `dumpbin /dependents` on both Rust launchers before printing `Ready`. They use the Windows Universal CRT and link the VC runtime statically. Test a fresh installation without the VC redistributable as well. A successful launch on a development machine can hide this dependency. The installed desktop must use the Windows GUI subsystem. Verify that opening the workbench from the tray creates no extra console window.

## Using a test kit

The kit includes a console executable, `ivoraige-cli.exe`, next to the GUI launcher. It reads the active slot each time it starts and passes arguments and streams directly to the selected runtime. Use `node test/native/setup-kit.mjs "PATH_PRINTED_AFTER_READY" --headless` for a temporary installation, CLI, repair, rollback and removal check without a window or tray icon. Supply a second supported Node executable to the build command to exercise a runtime change.

The core package ships the launcher modules in `src`, including `web-assets.mjs`. It does not need a `dist/web` directory. The headless test interrupts CLI setup after the route write, restarts the host and completes the original connection from the tray client. It also removes the shared module from the previous core slot, verifies that rollback leaves the Web slot active and restores the module before retrying.

The GUI preselects the best bundled workbench on fresh media, waits for a choice on online-only media, and keeps an explicit or installed choice on refresh. Only the final Open button starts the selected entry. Startup settings on tray-only installs use a short-lived native mode. Managed sign-in shortcuts pass `--login`, separate from manual `--launch` and explicit overrides.

Keep `ivoraige-setup.exe`, `setup.json` and `tools` together. Start the executable for a bilingual Slint window. Choose an available workbench or tray only, select optional components and review the paths. Setup lists complete local combinations first and also probes the configured catalog. This build uses an ephemeral Ed25519 key and a reserved invalid HTTPS origin. Local media works without a website. There is no production download channel.

On a managed tray-only installation, the first manual open can show the native basic settings window. Use the tray menu to reopen it. This mode of the same executable reads the active slot for each operation. The native observer checks presence, and an explicit start action uses the tray bridge. The short-lived client passes settings over private pipes to the existing owner. Saving does not send a translation request. The example has its own confirmation. Closing the window leaves the owner running.

If a connection was created but its key was not saved, choose **Finish** beside the same provider and short ID. Check the model and full preset address before saving. Enter a replacement key only on that screen. Ollama accepts a blank key for the local preset. Redirected or shared credentials need service management. If you stop a trial, use the result button or the displayed `text --task` command to read the original translation.

The installed copy of `ivoraige-setup.exe` opens maintenance. For changes and repair, enter the original `media` directory and refresh. Refreshing preserves the installed workbench, MCP and MinerU, or the changes you explicitly selected for that installation. If the selection is incomplete, Apply stays disabled. Supply the missing package or explicitly choose the components you want to keep. Reapplying a selection stages clean files. Rollback and removal need no media. Keep application and data directories separate. Quit all copies of the app before maintenance. The launcher `ivoraige.cmd` runs `ivoraige-setup.exe --launch`, which opens the active native tray. A managed login shortcut uses the same executable with `--login`. For a one-time launch override use `--launch --tray-only --no-host`.

The GUI and `ivoraige-setup.exe --request FILE.json` use the same controller. Replace these example paths with absolute paths. Use a new program directory with an existing parent for the first installation.

```json
{
  "action": "install",
  "destination": "C:\\Users\\example\\AppData\\Local\\ivoraige-program",
  "dataDir": "C:\\Users\\example\\Documents\\ivoraige-data",
  "bundle": "C:\\kit\\media",
  "scope": "user",
  "online": false,
  "selection": { "variant": "core", "mcp": false, "mineru": false }
}
```

- Actions include `list`, `status`, `install`, `modify`, `rollback` and `uninstall`. A modify request supplies the complete desired selection. The desktop variant includes Web assets. MCP is a registration switch. MinerU supplies the adapter, including its recovery script. Python and external engines need separate configuration.
- For a pre-authorized machine-scope VM test only, use `"scope": "machine"`, omit `dataDir` and choose a new direct child of Program Files. Check access denial first as a standard user. Run authorized installation separately on a disposable VM snapshot. Verify that two logins resolve different local profiles and that attempted shared maintenance refuses to change the installation. Restore the snapshot afterwards. Shared modification, removal and elevation are still unavailable.
- The maintenance entry verifies its pinned configuration and tool digests. Only trusted media or signed catalog assets can supply program files. The staged candidate must load the native addon and app under its own runtime before committing under the host maintenance lease. Before rollback, setup checks the recorded release digest, selected entry points and runtime. A missing, modified or unsealed previous version cannot be activated. Use signed media to repair older previews. Normal launch does not hash the release. Rollback selects the previous program directory. It cannot undo data migrations. Do not test with irreplaceable user data.
- Web is an add-on for a tray-only installation. Replacing a desktop release with Web requires an explicit local media choice.
- The program inventory rejects unrelated files on removal. Self-removal copies a temporary helper outside the installation and retires only the matching executable. The helper file may remain in the temporary directory. Old release directories are retained until removal. The maintenance runtime stays pinned across application updates.

The earlier CLI layout has no per-file digest record for a previous release. It checks the application's version, required dependencies and nonempty entry files under the maintenance lock before switching. A missing Web script leaves the active installation and rollback choice intact. Restore the previous files from trusted media before retrying.

See [test evidence and remaining release criteria](../docs/plan/0.1.x/evidence/managed-update-0.1.x.md).


## Preparing a production release candidate

The fixture commands above remain unchanged. They are not production media.
For a release candidate, use a fresh clean checkout at the reviewed commit on
Windows x64, the official Node.js executable pinned in .node-version (with npm), the MSVC and Rust
toolchains, and run `npm ci`. Use a clean build directory, not an earlier dist
tree. The orchestrator clears generated dist/web before building; it leaves other
outputs alone. Do not invoke build-setup.mjs --production directly on a retained
stage; matching metadata alone does not establish artifact provenance. No command
below creates a tag, uploads a Release or publishes to npm.

The production builder requires an externally managed Ed25519 signing key and
the separately established matching public key. Use an authorized key for the
chosen channel; test keys must stay on test channels. Keep the private key
outside the checkout, generated kit, CI artifact, and logs. The application
ships only the public key. The release manifest's signature is not Windows
Authenticode signing and does not establish SmartScreen reputation.

Set the two file paths in the signing environment, and set the actual HTTPS
manifest address in `$releaseChannel` before running:

```powershell
$env:IVORAIGE_RELEASE_KEY_FILE = $approvedPrivateKeyPath
$env:IVORAIGE_RELEASE_PUBLIC_KEY_FILE = $approvedPublicKeyPath
node scripts/build-release.mjs --channel $releaseChannel --desktop
```

The entry point builds the pinned application, Web assets, native host, tray,
portable ZIP, npm tarball and setup kit from the same clean source commit.
Omit `--desktop` for core and Web media. Desktop builds remain a preview; this
is not a declaration of Tauri 3 stability. MinerU bridge media is opt-in with
`--mineru` only after that component's distribution approval; the engine,
its Python environment, model weights, and font assets are not provided by
this switch.

The produced `media/offline.json` is a signed offline inventory for the entire
kit. Copy the entire setup directory for offline use: do not distribute the
launcher by itself. `media/current.json` is the separate signed online
inventory, valid for 30 days from assembly. The files named by it must be
served beside the manifest when the chosen channel is published. Refresh it
with the same approved signing identity before expiry; do not relax expiry
checks or point production to fixture URLs. The builder verifies local
signatures and content but does not contact the channel or verify hosting.
The current updater rejects redirects: the manifest and sibling assets must be
served by direct HTTPS 200 responses. Do not assume GitHub Release download URLs
work without confirming the actual channel behavior.

Append `--registry` only when preparing an npm registry candidate. It removes
the private flag from the staged tarball manifest, never from the checkout.
Otherwise the tarball remains a local installation candidate. Validate the
name/version, maintainers' publishing access and registry choice separately
before release. Registry candidate assembly does not reserve the name, login,
upload, or change a dist-tag.

The production builder also prints a separate setup archive directory. It
contains the full offline ZIP, an online bootstrap ZIP (setup executables,
setup.json, tools and signed evidence only, without application components or
media), and detached Ed25519-signed archive evidence (build-evidence.json and
build-evidence.sig). Verify either ZIP independently before extraction, with
both evidence files next to the ZIP and the trusted public key obtained
separately. The online ZIP depends on the authorized channel; it is not an
offline installer.

The setup builder prints the Ready directory. Verify the full kit there, or
the extracted offline kit, and explicitly select online verification when
checking an extracted online ZIP. Use a disposable Windows user/VM and private
temporary directory for native offline tests.

~~~powershell
node scripts/verify-setup-kit.mjs $offlineZip $approvedPublicKeyPath --archive-offline
node scripts/verify-setup-kit.mjs $onlineZip $approvedPublicKeyPath --archive-online
node scripts/verify-setup-kit.mjs $kit $approvedPublicKeyPath
node scripts/verify-setup-kit.mjs $extractedOnlineKit $approvedPublicKeyPath --online
$env:IVORAIGE_RELEASE_PUBLIC_KEY_FILE = $approvedPublicKeyPath
node test/native/setup-kit.mjs $kit --production --headless
node scripts/verify-candidate.mjs $commit $portableEvidence $npmEvidence
~~~

The signed kit evidence authenticates exact serialized bytes under the trusted
release public key, including source commit, channel, setup.json, both EXEs,
tools and media; it cannot be replaced along with a malicious executable.
The detached signature and evidence themselves are excluded from their file
inventory. The online verifier checks the exact signed bootstrap subset; the
default offline verifier requires the complete kit and both signed media
envelopes. The production native test verifies the complete kit again before
running the installer. This verifies the Ivoraige release identity, not
Authenticode or Windows publisher trust.
The npm and portable evidence retain
their existing format and exact-source verification. Run installed-package
smoke for both after final assembly; exercise real clean Windows installation
without VC redistributable, and check missing WebView2 behavior. The existing
fixture tests still cover runtime replacement and invalid media. Production
headless tests do not contact the real channel or alter user startup settings.

Before public distribution, review the actual artifact inventories, component
licenses and corresponding source, include SHA-256 checksums and release notes,
and choose the intended update channel and install combinations. Test the
public download and cross-version update only after the relevant release
operator has approved the channel and uploaded the matching signed files.
