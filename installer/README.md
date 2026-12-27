# Windows installation preview

The [Windows x64 wizard](windows/setup.iss) builds a single-file online installer and a complete offline installer. Both support installation, modification, repair, upgrade and removal. The [format 1 preview](#reproducing-the-format-1-preview) is kept to reproduce the old ZIP journey. No public channel is assumed.

## Install and remove

Open one EXE. Choose **Current user** (`%LOCALAPPDATA%\Programs\ivoraige`) or **All users** (`%ProgramFiles%\ivoraige`, requires elevation). Keep the default or choose a new or empty folder on a fixed local drive. When that scope already has a registered copy, setup opens its maintenance page and keeps its location.

1. The full build preselects the desktop and tray. The core and CLI are always present. Select Web separately for a browser entry. Web and desktop share one set of pages. The tray also works on its own. Clearing all optional components leaves the CLI, including MCP. PDF is a plugin.
2. Choose Start menu, desktop shortcut, PATH for new terminals and, with the tray, sign-in startup for the current user. Start menu is selected by default for graphical installs. Check the summary before installing.
3. The desktop needs WebView2. If the runtime is missing, review the Microsoft terms before agreeing to install it or go back and clear Desktop. The online bootstrapper needs a separate connection to Microsoft. The offline EXE can carry the standalone installer. Shared runtime downloads and disk use are separate from the program sizes shown.
4. Leave **Open ivoraige** selected to open the chosen entry after Finish, or clear it to finish quietly. A CLI-only install shows a PowerShell command. To uninstall, choose the matching scope in **Settings → Apps → Installed apps**. User data defaults to `%LOCALAPPDATA%\ivoraige`, outside the application directory. The uninstaller leaves user data and the shared Evergreen Runtime in place.

### Change or repair an installation

In **Settings → Apps → Installed apps**, find the matching ivoraige entry and choose **Modify**. The tray menu **修改或修复安装…** also opens the maintenance page for that copy. Both use the small installed online maintenance program. For offline maintenance, open the complete installer again and choose the original scope. Use a package that offers all currently installed components.

Two installations sharing a data directory can have only one sign-in shortcut for that account. If the other copy owns it, setup keeps that shortcut and finishes with a notice. Disable sign-in in the first tray before switching it on in the other.

- **Change** starts from the current selection and shortcuts. With an intact installation you can remove features and change shortcuts offline. The manager verifies reused files against the installed signed inventory as it stages them. It requests missing components from the matching release and downloads a fresh set if the local files are damaged.
- **Repair** replaces the current program files and launchers. It keeps the installation identity, component choices, user plugins and projects.
- **Uninstall** opens the registered uninstaller. Shortcuts and PATH entries belonging to this installation are removed. Other files in the selected folder stay there.

Save your work and close browser workbench tabs before applying changes. Setup asks the desktop, tray and local host to exit only after checking for active work. If another Windows session is using the same installation, let that user finish first. Reopen setup to complete an interrupted switch. The active program record and the revision registered with Windows determine whether to retain the new version or restore the old one.

### Update or return to a previous version

Use the workbench, tray or installed command line to check for and download an update. Run the last command **after** setup finishes to see the installed version.

~~~powershell
.\ivoraige-cli.exe update check
.\ivoraige-cli.exe update download
.\ivoraige-cli.exe update install
.\ivoraige-cli.exe update status
~~~

The check fetches a small signed offer. Download retrieves the matching signed catalog, online EXE and selected archives. A complete, unexpired download can run offline with the current choices. Adding an entry in setup may require a connection. The download estimate includes only missing components. If an archive is damaged, choose **Download update again** or repeat `update download` while connected. A failed retry leaves the previous download in place. Setup keeps the component choices and registration. If the old files are no longer online, use the original full EXE to repair or explicitly update with a newer EXE. After rollback, a newer manager refuses explicit change and repair requests for the older version.

- Reminders start enabled. Automatic download and next-start installation start disabled. Enable them separately with `update download-on` and `update nextStart-on`. Use the corresponding `-off` commands to deactivate them. An active workbench or tray can check in the background. CLI-only installations check on request.
- Scheduled installation applies to a current-user workbench opened through the regular shortcut. An explicit view, alternate directory, settings request, sign-in or tray-only launch keeps its original intent. The workbench opens after setup closes. All-users updates always require an interactive administrator decision.
- `update install --silent` returns when a current-user installer starts. For a synchronous upgrade wait for the matching newer offline EXE with `/ACTION=update` and the original scope. Use `/ACTION=modify` to change selections.
- Choose **Modify** in Windows and use **Return to** when the previous version supports the current selection. Setup authenticates the saved catalog and verifies each selected file during recovery. One previous program is retained. **Back up your data first.** Projects, settings and user plugins remain at their current versions. A previous application may be unable to open newer data. Recovery retains the newer launchers and maintenance tools. You can reinstall the version you just left interactively. Automatic installation skips that version.
- Each account and installation has a separate queue under `%LOCALAPPDATA%\ivoraige-updates`. A successful switch invalidates the previous download. Uninstall cleans the initiating account's queue where accessible. Other accounts' files are left alone. Source, portable and npm installations use their own upgrade procedures.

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
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-first.ps1 -Setup C:\Input\offline.exe -Results C:\Results -Explorer -Language zh -Screenshots
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\windows-setup-silent.ps1 -Setup C:\Input\offline.exe -Results C:\Results -MachineDesktop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-maintenance-ui.ps1 -Setup C:\Input\offline.exe -Results C:\Results
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\windows-setup-online.ps1 -Setup C:\Input\online.exe -Channel C:\Input\channel -Results C:\Results
~~~

Require exit code zero and `success: true` in the corresponding JSON report. Check `stage` if a probe stops early. Keep incomplete runs separate from successful ones.

- **first.json** uses the visible wizard in an interactive guest session. It changes choices, goes back, checks the restored summary and shortcuts, and checks that launch waits for Finish. With launch enabled it checks a usable paired desktop, closes the window, opens the workbench from the tray and checks the page again. `-Explorer` double-clicks a verified copy through File Explorer with no arguments, preserves default shortcuts and expects the guest language indicated by `-Language`. In a Simplified Chinese guest the component list is checked for repeated missing-glyph boxes. `-Screenshots` also records the wizard client area for visual review. `-NoLaunch` clears Open and checks that the app stays closed. Add `-TestSignIn` to select sign-in startup and invoke the actual Startup shortcut separately. With no saved startup preference only the tray should appear. With launch enabled the test also checks same-user process tokens and rejects enabled administrator rights.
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

Use a fresh clean checkout at the reviewed commit on Windows x64. Prepare the compiler, Microsoft files, dependencies and toolchains in [component inputs](#windows-x64-component-inputs). The release command builds the native entries, desktop, settings, tray, Web assets, npm tarball, portable ZIP and Windows program components. The two EXEs, channel TAR and signed evidence share a new `windows` output folder. These commands create no tags, published packages or site deployments.

For a rehearsal use a disposable loopback channel. Only the test public key is saved next to the output.

~~~powershell
node scripts/build-release.mjs --compiler $iscc --webview2 $webView2 --test-port 19876
node scripts/verify-setup-kit.mjs $windowsOutput $testPublicPem --test
~~~

For an isolated update test use the [two-version procedure](../docs/plan/0.1.x/evidence/windows-update-channel.md). Two independent rehearsal commands create different keys.

A release operator supplies the approved direct HTTPS `current.json` URL and established matching Ed25519 key paths in a private environment. Keep the private key outside source, logs, archives, CI and the deployment environment. Ship only the public key and verify it independently. Ed25519 identifies signed release content. It provides no Windows Authenticode or SmartScreen reputation.

~~~powershell
$env:IVORAIGE_RELEASE_KEY_FILE = $approvedPrivateKeyPath
$env:IVORAIGE_RELEASE_PUBLIC_KEY_FILE = $approvedPublicKeyPath
node scripts/build-release.mjs --channel $releaseChannel --compiler $iscc --webview2 $webView2
node scripts/verify-setup-kit.mjs $windowsOutput $approvedPublicKeyPath
node scripts/verify-setup-kit.mjs $offlineExe $approvedPublicKeyPath --offline
node scripts/verify-setup-kit.mjs $onlineExe $approvedPublicKeyPath --online
node scripts/verify-setup-kit.mjs $channelTar $approvedPublicKeyPath --channel
node scripts/verify-candidate.mjs $commit $portableEvidence $npmEvidence "$windowsOutput\build-evidence.json"
~~~

Use `--no-web`, `--no-tray`, `--no-desktop` or `--no-webview2` for reduced builds. An optional `--registry` flag only prepares a publishable npm package. To verify a single download keep its original filename, adjacent `build-evidence.json` and `build-evidence.sig`, the reviewed checkout and an independent public key. Run the real [Sandbox checks](#windows-sandbox-checks) and review licenses and source availability before distribution.

## Reproduce the offline installer journey

The portable smoke test and the headless setup request never click the
installer, use the tray menu or wait for a workbench page. For the historical Windows
x64 ZIP candidate, use a clean interactive Windows Sandbox with Windows
PowerShell 5.1 and UI Automation. Use the archived format 1 verification procedure and original evidence. Use a fresh directory under an existing parent.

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

The proposed update URL is `https://kongouairlines.github.io/ivoraige/updates/windows-x64/current.json`. Deployment needs a separately approved release. Retain the channel URL and public key across versions. Installed clients require direct HTTPS responses.

1. Keep the versioned online and offline EXEs, `ivoraige-<version>-windows-x64-channel.tar`, `build-evidence.json` and `build-evidence.sig` together on the immutable release. The TAR contains signed `current.json`, signed `update.json` and program archives. The offer identifies the separate online EXE. The offline EXE and Microsoft standalone runtime stay out of Pages.
2. Set Pages to GitHub Actions, restrict the github-pages environment to main with an authorized required reviewer, and configure `IVORAIGE_RELEASE_PUBLIC_KEY_PEM` as a repository variable holding the independently verified **public** PEM. The [manual workflow](../.github/workflows/publish-update-pages.yml) checks out the release tag and downloads the TAR, online EXE and evidence. Preparation verifies these before writing a fresh site. The deploy job needs environment approval. A final probe compares both published envelopes and streams every declared download.
3. For initial deployment leave `renewed_manifest` empty. Production manifests expire after 30 days. Before expiry the release operator can sign an extension from the same clean checkout and immutable release files. Supply the single-line public result as `renewed_manifest` for the **same** tag. The input holds an expiry and two signatures. Staging reconstructs both envelopes from the authenticated archive. The offline EXE stays unchanged.

~~~powershell
node scripts/stage-pages.mjs --archive $channelTar --key $approvedPublicKeyPath --channel $releaseChannel --output $newSite
node scripts/renew-update-manifest.mjs --archive $channelTar --channel $releaseChannel --output $newRenewal
node scripts/stage-pages.mjs --archive $channelTar --key $approvedPublicKeyPath --channel $releaseChannel --output $renewedSite --renewed $newRenewal
node scripts/verify-pages-channel.mjs --channel $releaseChannel --key $approvedPublicKeyPath --version $version
~~~

Keep signing keys and package tokens out of the workflow. Retain approved files for offline repair. A client observing a partial deployment should retry after publication completes. Never replace a signed release file in place. Check [Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) and [workflow configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) before first publication.
