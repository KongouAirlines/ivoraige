# Windows installation preview

The [Windows x64 wizard](windows/setup.iss) builds a single-file online installer and a complete offline installer. Both support installation, modification, repair and removal. These are private format 2 test builds. The [rollout](../docs/plan/0.1.x/rollout.md) assigns updates and release tooling to step 09. The [format 1 preview](#reproducing-the-format-1-preview) and the older ZIP procedures below it are separate.

## Install and remove

Open one EXE. Choose **Current user** (`%LOCALAPPDATA%\Programs\ivoraige`) or **All users** (`%ProgramFiles%\ivoraige`, requires elevation). Keep the default or choose a new or empty folder on a fixed local drive. When that scope already has a registered copy, setup opens its maintenance page and keeps its location.

1. The full build preselects the desktop and tray. The core and CLI are always present. Select Web separately for a browser entry. Web and desktop share one set of pages. The tray also works on its own. Clearing all optional components leaves the CLI, including MCP. PDF is a plugin.
2. Choose Start menu, desktop shortcut, PATH for new terminals and, with the tray, sign-in startup for the current user. Start menu is selected by default for graphical installs. Check the summary before installing.
3. The desktop needs WebView2. If the runtime is missing, review the Microsoft terms before agreeing to install it or go back and clear Desktop. The online bootstrapper needs a separate connection to Microsoft. The offline EXE can carry the standalone installer. Shared runtime downloads and disk use are separate from the program sizes shown.
4. Leave **Open ivoraige** selected to open the chosen entry after Finish, or clear it to finish quietly. A CLI-only install shows a PowerShell command. To uninstall, choose the matching scope in **Settings → Apps → Installed apps**. User data defaults to `%LOCALAPPDATA%\ivoraige`, outside the application directory. The uninstaller leaves user data and the shared Evergreen Runtime in place.

### Change or repair an installation

In **Settings → Apps → Installed apps**, find the matching ivoraige entry and choose **Modify**. The tray menu **修改或修复安装…** also opens the maintenance page for that copy. Both use the small installed online maintenance program. For offline maintenance, open the complete installer again and choose the original scope. Use a package that offers all currently installed components.

Two installations sharing a data directory can have only one sign-in shortcut for that account. If the other copy owns it, setup keeps that shortcut and finishes with a notice. Disable sign-in in the first tray before switching it on in the other.

- **Change** starts from the current selection and shortcuts. On a matching release, online setup downloads newly selected components and checks the local files it reuses against the incoming signed inventory. If a file fails that check it fetches a fresh set of selected archives.
- **Repair** replaces the current program files and launchers. It keeps the installation identity, component choices, user plugins and projects.
- **Uninstall** opens the registered uninstaller. Shortcuts and PATH entries belonging to this installation are removed. Other files in the selected folder stay there.

Save your work and close browser workbench tabs before applying changes. Setup asks the desktop, tray and local host to exit only after checking for active work. If another Windows session is using the same installation, let that user finish first. Reopen setup to complete an interrupted switch. The active program record and the revision registered with Windows determine whether to retain the new version or restore the old one.

### Silent setup

Use one scope and list exactly the components and tasks you want. This example installs the offline tray and command line for one user, without opening a workbench or enabling sign-in startup.

~~~powershell
$setup = '.\ivoraige-0.1.0-windows-x64-offline.exe'
$options = '/CURRENTUSER /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LANG=en /COMPONENTS=base,tray /TASKS=startmenu,addpath'
$p = Start-Process -FilePath $setup -ArgumentList $options -WindowStyle Hidden -PassThru -Wait
if ($p.ExitCode -ne 0) { throw "Setup failed ($($p.ExitCode))" }
~~~

- On an existing copy, use `/ACTION=modify` to change the selected entries or tasks. Use `/ACTION=repair` to reinstall the existing selection. Leave the location unchanged. A busy installation returns a nonzero result. Inspect the setup log and retry after the work finishes.
- `/ALLUSERS` selects a machine install. `/DIR="D:\Apps\ivoraige"` overrides the destination. The language codes are `en` and `zh`.
- `/COMPONENTS=base` selects CLI only. Add `desktop`, `web` and `tray` as available in the build. `/TASKS=""` clears optional tasks. Available tasks are `startmenu`, `desktopicon`, `addpath`, `login` (tray) and `webview2` (desktop with dependency support).
- Silent setup skips the post-install launch. Prefer a preinstalled WebView2 for unattended desktop tests. If it is missing, installation requires the `webview2` task and explicit authorization via `/ACCEPTWEBVIEW2=1` after reviewing and accepting the applicable Microsoft terms. The tests below never supply this flag.
- Check the resulting registration and shortcuts as well as the exit code. Sign-in setup can fail after file installation. For silent removal use the registered uninstaller for that scope with `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART`.

## Windows x64 component inputs

Run from the repository root in a fresh Windows x64 build tree. Use the pinned official Node.js 26.15.1 x64 distribution with npm, the pinned DSH checkout (`npm run setup:dsh`), MSVC x64, the Windows SDK, Rust with Cargo and the lockfiles. Install development dependencies with `npm ci`. Use private TEMP and TMP directories. The distribution script recreates its application stage under `evaluation/runs/distribution-0.1.0/windows-x64`. Choose new, separate input and output paths with existing parents.

For the full example, prepare these local inputs first.

- Set `$iscc` to the **Inno Setup 7.1.1 x64** `ISCC.exe` in the reviewed compiler distribution, with `license.txt` and the language files available. The [compiler driver](../scripts/build-windows-installer.mjs) checks the executable's pinned SHA-256 and `--version` and disables IDE sign tools.
- Put Microsoft's original `MicrosoftEdgeWebview2Setup.exe` and `MicrosoftEdgeWebView2RuntimeInstallerX64.exe` in `$webView2`. Review their Microsoft Authenticode signatures and versions at intake. The builder checks size and SHA-256 against [the build lock](../scripts/windows-webview2.json). Use [Microsoft's distribution guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) and review [the intake requirements](../docs/plan/0.1.x/evidence/windows-component-inputs.md#webview2) before updating these inputs.
- Include `evergreen-terms-en-us.json` in the same folder. It must contain `source` set to `https://developer.microsoft.com/microsoft-edge/api/eula/webview2?locale=en-us` and the reviewed Evergreen section HTML in `evergreenHtml`. The compiler driver checks the exact URL and HTML digest before generating the displayed terms. If these inputs are unavailable, use the build without bundled WebView2 described below.

~~~powershell
$iscc = 'C:\BuildTools\Inno Setup 7\ISCC.exe'  # adjust to the reviewed distribution
$webView2 = 'evaluation\runs\webview2-0.1.0'
$inputs = 'evaluation\runs\windows-inputs-0.1.0'
$output = 'evaluation\runs\windows-wizard-0.1.0'
$bin = 'installer\target\release'

npm run build
node scripts/build-windows-host.mjs --tray
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --features settings --bin ivoraige-settings
Copy-Item -LiteralPath "$bin\ivoraige-settings.exe" -Destination dist/tray/
node scripts/settings-notices.mjs
node scripts/build-distribution.mjs
cargo build --locked --release --manifest-path desktop/Cargo.toml
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --bin ivoraige --bin ivoraige-cli
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --features maintenance --bin ivoraige-maintenance
node scripts/build-setup.mjs --output $inputs --webview2 $webView2 --test-port 19876
node scripts/build-windows-installer.mjs --inputs $inputs --output $output --compiler $iscc --bin $bin --webview2 $webView2
~~~

Adjust `$bin` and use `--desktop FILE` when overriding `CARGO_TARGET_DIR`. The notices generators use locked, offline Cargo metadata for the Windows target. Use the same populated Cargo cache as the corresponding build. The compiler driver bundles the maintenance worker’s notices and the compiler license.

### Optional builds

Pass these switches to [build-setup.mjs](../scripts/build-setup.mjs) before compiling the wizard.

| Option | Effect |
| --- | --- |
| `--stage PATH` | Read the prepared `app` and `runtime` trees here. |
| `--desktop FILE`, `--tray FILE` | Use matching native binaries at the specified paths. The tray needs `ivoraige-settings.exe` and `SETTINGS-NOTICES.txt` beside it. |
| `--no-tray` | Omit the tray and skip its build, settings build, copy and settings notices steps. |
| `--no-web` | Omit the browser entry. Desktop still includes the shared pages. |
| `--no-desktop` | Skip the desktop build and omit `--webview2` from both commands. Web becomes the recommended workbench if included. |
| `--no-webview2` | Replace `--webview2 $webView2` with this switch on the input command and omit `--webview2` from the compiler command. Desktop then requires an existing Evergreen Runtime. |

The installed launchers and icon-only process do not load Slint. The separate settings executable uses [Slint 1.19.1](https://crates.io/crates/slint/1.19.1) and ships with its [royalty-free desktop license](LicenseRef-Slint-Royalty-free-2.0.md). **Help → About ivoraige** displays the official `AboutSlint` widget. The settings notices include the active normal dependency tree, code generators and links to reviewed copies of license texts missing from published crates. Regenerate notices after dependency changes. Review license texts, embedded resources and [supplemental upstream notices](../scripts/licenses/0.1.0/) before distributing binaries.

### Outputs and trust

The compiler writes `ivoraige-0.1.0-windows-x64-online.exe` and `ivoraige-0.1.0-windows-x64-offline.exe` to `$output`. The online EXE fetches `current.json` and the selected program archives from the same directory. The offline EXE embeds the offline inventory and program archives. Each carries its own Microsoft installer when enabled. Keep the separate `$inputs\online`, `$inputs\offline` and `$inputs\channel` build trees private. The channel contains no Microsoft executable.

The local CLI generates a fresh Ed25519 key per build. Pair the online EXE with `$inputs\channel` from **that same build**. The catalog expires after one hour by default. Rebuild the inputs and both EXEs into new directories if it expires. `--test-port 19876` embeds `http://127.0.0.1:19876/current.json`. Omitting the port selects the unreachable `https://fixture.invalid/current.json` placeholder. The local CLI has no production URL switch. For a release channel the URL must use HTTPS and end in `/current.json`, without credentials, query or fragment. HTTP is allowed only on `127.0.0.1` for tests. Building the EXEs starts no server and publishes nothing.

The compiler driver verifies both signed catalogs against the embedded public key and compares program components. The worker verifies the selected catalog signature, version, purpose and online expiry, then checks archive digests, lengths and member paths during staging. This protects component delivery. Windows Authenticode signing of the final EXE is separate.

### Local checks

~~~powershell
node --test test/install-plan.test.mjs test/release-media.test.mjs test/windows-webview2.test.mjs test/settings-notices.test.mjs
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --features settings --bin ivoraige-settings
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --features maintenance --bin ivoraige-maintenance
~~~

For a full build, the following opt-in test stages the actual offline inputs in a temporary directory without launching them.

~~~powershell
$env:IVORAIGE_TEST_COMPONENTS = (Resolve-Path "$inputs\offline").Path
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --features maintenance --bin ivoraige-maintenance -- stages_real_node_archives --ignored --nocapture
~~~

## Windows Sandbox checks

Use a **fresh Windows Sandbox for each command** below. Set `<Networking>Disable</Networking>` in the `.wsb` configuration. Use the 64-bit guest account `WDAGUtilityAccount`, no existing ivoraige install or data and no `IVORAIGE_DATA_DIR` override. Map a dedicated input folder read-only at `C:\Input` and a fresh, separate writable results folder at `C:\Results`. Run the commands inside the guest only.

Copy both full EXEs as `offline.exe` and `online.exe` to the input folder. Include `$inputs\channel` as `C:\Input\channel` with `current.json` and all five `.tgz` archives. Copy all `windows-setup-*.ps1` scripts including the shared wizard helper and the separate session probe from [test/native](../test/native/) plus `windows-workbench.ps1` and `setup-journey-windows.cs` into the same input folder. Preserve file encoding. Desktop cases need a working WebView2 in the guest.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-first.ps1 -Setup C:\Input\offline.exe -Results C:\Results -Language en
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-first.ps1 -Setup C:\Input\offline.exe -Results C:\Results -Language zh -NoLaunch -TestSignIn
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\windows-setup-silent.ps1 -Setup C:\Input\offline.exe -Results C:\Results -MachineDesktop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-maintenance-ui.ps1 -Setup C:\Input\offline.exe -Results C:\Results
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\windows-setup-online.ps1 -Setup C:\Input\online.exe -Channel C:\Input\channel -Results C:\Results
~~~

Require exit code zero and `success: true` in the corresponding JSON report. Check `stage` if a probe stops early. Keep incomplete runs separate from successful ones.

- **first.json** uses the visible wizard in an interactive guest session. It changes choices, goes back, checks the restored summary and shortcuts, and checks that launch waits for Finish. With launch enabled it checks a usable paired desktop and the tray action. `-NoLaunch` clears Open and checks that the app stays closed. Add `-TestSignIn` to select sign-in startup and invoke the actual Startup shortcut separately. With no saved startup preference only the tray should appear. With launch enabled the test also checks same-user process tokens and rejects enabled administrator rights.
- **silent.json** requires the elevated guest account. It checks rejection of a nonempty target and a new test folder whose children would grant ordinary users write access. It then checks all-users Web and current-user tray installs, registration, shortcuts, PATH, sign-in, removal and preservation of unrelated files and data. `-MachineDesktop` adds desktop to the all-users Web test and requires a working machine-wide WebView2. This leaves test files in the disposable guest.
- **maintenance-ui.json** uses the real Start menu shortcut, opens and cancels maintenance from the tray, changes a running desktop and tray to a desktop alone, repairs it and checks the reopen time against the wizard exit. An unsaved setting must block both repair and uninstall without changing its value.
- **maintenance.json** checks the all-users copy against an occupied session and an open binary handle. It then changes the installed selection, repairs a missing page and checks that removal preserves an unrelated file. See the [two-session procedure](../docs/plan/0.1.x/evidence/windows-maintenance.md#sessions). It also locks an ordinary Web resource during removal and repair. The silent test covers a locked desktop shortcut and reopens setup with interruptions before and during Windows integration.
- **online.json** serves only the allowlisted files on the guest loopback port. It tests a missing archive and an altered signature, then all eight entry selections, actual downloads, installed files and uninstall. It also invokes the registered Modify command, checks incremental transfers and restores a same-size damaged file and a missing launcher. Run it before the signed catalog expires. A rejected desktop selection cannot count as success.

These tests leave standard-user elevation prompts, public HTTPS delivery and Microsoft runtime installation for separate verification.

## Windows x64 installed launchers

The new launchers read `maintenance/installation.json` once. They use the selected version under `versions` and keep data per user. The root GUI opens the selected workbench directly. A tray is optional. A client can keep using the root `ivoraige-cli.exe` after a version switch. The optional PATH command is a console copy at `bin/ivoraige.exe`.

~~~powershell
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --lib
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --bin ivoraige --bin ivoraige-cli
node test/native/windows-installed-entries.mjs installer/target/release
~~~

Use the actual Cargo release directory when overriding `CARGO_TARGET_DIR`. This test runs both EXEs in a temporary installation with diagnostic scripts. It exercises argument boundaries, redirected streams, data paths and a change of active version. The [installed entry checks](../docs/plan/0.1.x/evidence/windows-installed-entries.md) distinguish these tests from window and setup acceptance. The format 1 build still puts the old console executable in its kits.

The format 2 desktop confirms a paired page, including when a second launch activates the existing window. A browser request confirms only the handoff to Windows. `ivoraige.exe --tray-only` asks for an icon without opening a window. With only the tray selected, `ivoraige.exe --settings` opens its on-demand basic settings. A missing tray does not prevent direct desktop use. See the [Sandbox reproduction and results](../docs/plan/0.1.x/evidence/windows-launch-lifecycle.md).

For desktop prerequisites, run `ivoraige-desktop.exe --check-webview2` in the intended user's context and wait for its exit status. Zero indicates the loader found a runtime. Only an interactive workbench check proves that the page loads. When Windows Sandbox has a serviced system WebView2 but the loader cannot find its registration, the desktop can use that runtime for its own process. Explicit selections and policy take precedence.

## Reproducing the format 1 preview

These commands exercise the Rust/Slint preview from PR #127. The [Windows installer comparison](../docs/plan/0.1.x/evidence/windows-installer-comparison.md) covers the separate single-file experiments and the [selected implementation](../docs/plan/0.1.x/installation.md#implementation-choice). The preview still uses the original ZIP layout. Reproducing its behavior does not qualify a release.

Build on Windows x64 with the repository's Node and MSVC toolchains, a Rust toolchain with Cargo (tested with 1.100.1), and the normal development dependencies. Use a private test directory as TEMP and TMP. Use a separate interactive session for the last three checks in the first block. They briefly display setup and real tray icons. The startup probe writes a volatile HKCU preference key for a fresh randomized test domain and removes it on normal exit. It does not register a login item.

```powershell
npm run build
node scripts/build-windows-host.mjs --tray
node scripts/build-windows-host.mjs --setup-startup-test
node scripts/build-windows-host.mjs --tray-driver
node scripts/build-distribution.mjs
cargo build --locked --release --manifest-path desktop/Cargo.toml
node scripts/build-setup-format1.mjs desktop/target/release/ivoraige-desktop.exe C:\path\to\another-supported\node.exe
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

The release command below still builds the format 1 ZIP preview during migration.

The fixture commands above remain unchanged. They are not production media.
For a release candidate, use a fresh clean checkout at the reviewed commit on
Windows x64, the official Node.js executable pinned in .node-version (with npm), the MSVC and Rust
toolchains, and run `npm ci`. Use a clean build directory, not an earlier dist
tree. The orchestrator clears generated dist/web before building; it leaves other
outputs alone. Do not invoke build-setup-format1.mjs --production directly on a retained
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
is not a declaration of Tauri 3 stability. Production setup no longer accepts
a separate MinerU option. The format 1 test fixture retains its historical
flags for protocol regression only. PDF engines are separate plugin inputs.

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

## Reproduce the offline installer journey

The portable smoke test and the headless setup request never click the
installer, use the tray menu or wait for a workbench page. For the Windows
x64 ZIP candidate, use a clean interactive Windows Sandbox with Windows
PowerShell 5.1 and UI Automation. Verify the archive against its signed
release evidence as above. Use a fresh directory under an existing parent.

~~~powershell
node scripts/run-setup-journey.mjs stage $offlineZip evaluation/runs/offline-gui-1
~~~

Compare the staged SHA-256 to the verified digest. Open the generated
`offline.wsb` once. The guest has networking and clipboard sharing disabled.
Only the archive and probes go into the read-only input mapping. The only
writable mapping is this run's empty results directory. Leave the guest
desktop interactive until `results/guest.json` says `finished`. Close the
Sandbox to discard the installation. Then run this on the host.

~~~powershell
node scripts/run-setup-journey.mjs report evaluation/runs/offline-gui-1
~~~

Exit zero requires positive GUI evidence. A missing guest login, a partial
report or a successful probe that observed a broken product returns nonzero.
Use the [reproduction record](../docs/plan/0.1.x/evidence/windows-setup-journey.md)
to interpret the stages. Keep raw evidence local. This exercises the old ZIP
and its same-version repair. Repeat the journey on the new EXE with its own
wizard and maintenance checks before release.

## GitHub release and Pages update-channel operation

The proposed public update catalog lives at:

    https://kongouairlines.github.io/ivoraige/updates/windows-x64/current.json

The channel URL and Ed25519 public key are embedded in installed setup media.
Keep the URL directly reachable and the same release identity for later
versions. GitHub Releases hosts the downloadable versioned ZIPs and npm hosts
the registry package; Pages hosts only the online signed current catalog and
its referenced component files. GitHub release download redirects are acceptable
for the deployment workflow fetching an asset, not for the installed updater,
which requires direct HTTPS responses and verifies signed byte lengths and hashes.

Before the first public deployment (manual maintainer decisions):

- Merge the reviewed preparation workflow and choose the exact release source
  commit. In repository Settings / Pages choose GitHub Actions as the source.
  Configure the github-pages deployment environment before its first run: restrict
  to main and set an authorized required reviewer. The workflow runs only on
  manual dispatch and the deploy job requires the environment's approval. An
  environment created automatically on first use may not have approval rules.
- Create the long-term Ed25519 release identity under the operator's control,
  outside the repository, and make a protected backup separately. Do not commit
  or upload the private key; keep the public key and fingerprint independently
  verified. For example, the operator can use local OpenSSL to create an Ed25519
  PEM private key and export its public PEM:

  ~~~powershell
  openssl genpkey -algorithm ED25519 -out $privateKeyPath
  openssl pkey -in $privateKeyPath -pubout -out $publicKeyPath
  node --input-type=module -e "import { createHash, createPublicKey } from 'node:crypto'; import { readFileSync } from 'node:fs'; console.log(createHash('sha256').update(createPublicKey(readFileSync(process.argv[1])).export({type:'spki',format:'der'})).digest('hex'))" $publicKeyPath
  ~~~

  The creation command is for the operator, not an automated CI step. Use a
  new private file on an encrypted, access-controlled location and verify the
  backup can be restored. The current builder takes a readable PEM file; do not
  put it in the checkout or a temporary upload directory. A future CI secret
  could be considered only in a separately approved protected signing workflow;
  the recommended first release keeps the private key offline. Set the
  repository Actions variable IVORAIGE_RELEASE_PUBLIC_KEY_PEM to the independently
  verified **public PEM only**, not the private key or package registry token.
- Build and independently verify production candidates with this key and exact
  channel. The offline ZIP and both detached archive evidence files must be
  immutable for that version. In addition to normal release assets, upload the
  archive evidence JSON and signature under the unambiguous asset names
  setup-archives-build-evidence.json and setup-archives-build-evidence.sig.
  They are copied from the archive output directory, not from the extracted kit's
  different build-evidence files. Preserve original names locally for verification.
- After explicit release authorization, create the version tag pointing at the
  verified commit and prepare the corresponding GitHub Release. The manual
  workflow Publish signed update channel (manual) accepts that release tag on
  main. It downloads the signed offline ZIP and its detached archive evidence,
  verifies the precise source and independently established key, creates the
  static Pages artifact (current.json and the signed assets only), and submits a
  protected deployment. No binaries are committed to the code branch. If the
  repository token cannot read draft release assets, do not broaden permissions
  automatically: publish the approved Release first, deploy Pages immediately
  afterward, and publish the npm candidate after the live channel verifies in
  the same release window. These separate services cannot publish atomically.

The workflow's read-only final job checks the live catalog bytes against the
staged hash, validates its signature and version, and downloads each declared
payload via direct HTTPS 200 to verify signed byte lengths and digests. A failed
job may reflect a stale Pages cache rather than a corrupt stored package. Repeat
the read-only check after the deployment stabilizes; never bypass a hash mismatch
or switch to following redirects. The same verification can be run manually:

~~~powershell
node scripts/verify-pages-channel.mjs --channel $releaseChannel --key $approvedPublicKeyPath --version $releaseVersion
~~~

To prepare a local static site without publishing (from the clean release
checkout, with the offline ZIP and its original archive evidence alongside it):

~~~powershell
node scripts/stage-pages.mjs --archive $offlineZip --key $approvedPublicKeyPath --channel $releaseChannel --output $newSiteDirectory
~~~

A catalog expires after 30 days for **online** delivery. The immutable signed
offline kit remains verifiable and usable after that date; its online catalog
is authenticated as historical data, not treated as valid online. Keep the
released ZIP and signed evidence unchanged. Before expiry, renew only the
public current.json envelope using the original released media and the same
independently protected release key:

~~~powershell
node scripts/renew-update-manifest.mjs --media $releasedKitMedia --channel $releaseChannel --output $newCurrentFile
~~~

Supply the existing private and public key file paths as for build-release.
This command verifies the original signed media, changes only expires, and
writes a new signed current envelope to a new file. Dispatch the same release
tag again with renewed_manifest set to the single-line JSON from that public
envelope; it must describe exactly the matching immutable assets, not a newly
built binary. No private key or npm token is sent to the Pages workflow. Renew
several days before expiry rather than disabling the freshness check.

Pages is appropriate for an initial open-source release, not an unlimited
binary CDN. Official [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
include a 1 GB published site ceiling and a 100 GB/month soft bandwidth limit.
The current full static media set is approximately 125 MB, including the
bundled Node runtime. Keep versioned complete archives on Releases for
reinstallation and rollback; the installation's local previous slot also
supports rollback. Pages serves the current set, so a deployment replaces the
old catalog and files. Some names (Node and tray binaries) are not versioned;
a cached old catalog racing a newer deployment may cause a safe digest failure
and retry. Do not overwrite a version's signed artifacts in Releases or weaken
client verification to hide that transition. Monitor usage and plan an
alternative CDN/storage service if needed. Preserve the existing direct
channel URL and key for installed clients (for example, continue serving the
old path until a reviewed client migration); redirecting it alone is not a
compatible migration.

See [Pages workflow configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
and [deployment environment protection](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
