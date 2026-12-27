# Windows x64 installer

ivoraige 0.1.0 is preparing for its first release. No public installers, npm package or update service are available. Use local builds and an isolated test channel. See the [installation guide](../docs/plan/0.1.0/installation-guide.md) for user instructions and [release verification](../docs/plan/0.1.0/installation-maintenance.md) for the complete candidate.

## Install and remove

Open one EXE. The online installer downloads the selected program components. The full offline installer includes them and the Microsoft WebView2 standalone installer. Choose **Current user** (`%LOCALAPPDATA%\Programs\ivoraige`) or **All users** (`%ProgramFiles%\ivoraige`, elevation required), then a new or empty directory on a fixed local drive.

Desktop and tray are selected by default in the full build. Web is a separate browser entry. Clearing all optional entries leaves the CLI and MCP. Only desktop needs WebView2. If missing, review Microsoft's terms before installing it or deselect desktop. The online bootstrapper also needs a connection to Microsoft. Shared runtime sizes are separate from the program estimate.

Graphical installs default to a Start menu shortcut. The desktop shortcut, PATH and current-user sign-in startup are optional. Sign-in requires the tray. Review the summary before installing. The selected entry opens only after Finish and only if the launch box stays checked.

### Change or repair an installation

Choose **Modify** in Windows Installed apps or **修改或修复安装…** in the tray. Both open the installed maintenance wizard. Reopening an installer for the same scope also finds the existing copy and keeps its location.

- **Change** starts from the installed choices. An intact, matching version can reuse local files when removing entries or changing shortcuts. New or damaged components may need a download.
- **Repair** replaces program files and launchers while keeping the selected entries and personal data. For offline maintenance or after a rollback, use the full installer matching the active version and components.
- **Uninstall** removes the registered program and its own integration. It retains unrelated files, personal data, plugins and the shared WebView2 runtime.

Save edits, close the standalone settings window and browser workbench tabs and let active tasks finish. Setup checks before asking the desktop, tray and service to exit. If busy, check other sessions and applications holding files open. Reopen setup in the same scope to recover an interrupted switch. If initial registration was interrupted after the files were prepared, reopen the same installer in the original scope. Keep the installed records intact.

Two copies sharing a data directory can have only one sign-in shortcut per account. To switch, disable sign-in in the first tray before enabling it in the other.

### Update or return to a previous version

Use the workbench, tray or installed command line with a working update source. The install command hands off to setup. Check status after the wizard exits.

~~~powershell
.\ivoraige-cli.exe update check
.\ivoraige-cli.exe update download
.\ivoraige-cli.exe update install
.\ivoraige-cli.exe update status
~~~

An unexpired complete download works offline with the existing choices. Adding an entry can require more files. Repeat `update download` to repair a damaged archive. Reminders start enabled. Automatic downloads and installation on the next normal workbench launch are opt-in. All-users changes require an interactive administrator decision.

For a synchronous upgrade, wait for a newer full installer with the original scope and `/ACTION=update`. To return to the one retained program version, choose **Modify** then **Return to** if it supports the current selection. Back up first. The newer maintenance program and launchers remain, and projects, settings and plugins do not revert. The older application may not read newer data.

### Silent setup

This PowerShell example installs the CLI and tray without starting a workbench or enabling sign-in.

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

Use the official Node.js 26.15.1 x64 distribution with npm, Git, MSVC x64, Windows SDK and Rust with Cargo. Run `npm ci` in the repository root. Use private TEMP and TMP directories. Building recreates the stage under `evaluation/runs/distribution-0.1.0/windows-x64`. Preserve previous candidates separately.

- Set `$iscc` to the reviewed Inno Setup 7.1.1 x64 `ISCC.exe` with its language files and `license.txt`. The [compiler driver](../scripts/build-windows-installer.mjs) checks the compiler hash and version and disables IDE sign tools.
- Put Microsoft's original `MicrosoftEdgeWebview2Setup.exe` and `MicrosoftEdgeWebView2RuntimeInstallerX64.exe` in `$webView2`. Check Microsoft signatures and versions at intake. The builder checks size and SHA-256 against the [lock](../scripts/windows-webview2.json). See [Microsoft distribution guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) and [intake requirements](../docs/plan/0.1.x/evidence/windows-component-inputs.md#webview2).
- Include `evergreen-terms-en-us.json` in that folder. Set `source` to `https://developer.microsoft.com/microsoft-edge/api/eula/webview2?locale=en-us` and `evergreenHtml` to the reviewed Evergreen section HTML. The compiler checks both before generating the terms.

For a complete candidate go directly to [the release command](#preparing-a-production-release-candidate). For wizard development only, build the inputs and EXEs separately. Use new output paths with existing parents.

~~~powershell
$iscc = 'C:\BuildTools\Inno Setup 7\ISCC.exe'  # adjust to the reviewed distribution
$webView2 = 'evaluation\runs\webview2-0.1.0'
$inputs = 'evaluation\runs\windows-inputs-0.1.0'
$output = 'evaluation\runs\windows-wizard-0.1.0'
$bin = 'installer\target\release'

npm run setup:dsh
npm run build
node scripts/build-windows-host.mjs --tray
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --features settings --bin ivoraige-settings
Copy-Item -LiteralPath "$bin\ivoraige-settings.exe" -Destination dist/tray/
node scripts/windows-notices.mjs settings
node scripts/build-distribution.mjs
cargo build --locked --release --manifest-path desktop/Cargo.toml
node scripts/windows-notices.mjs desktop
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --bin ivoraige --bin ivoraige-cli
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --features maintenance --bin ivoraige-maintenance
node scripts/build-setup.mjs --output $inputs --webview2 $webView2 --test-port 19876
node scripts/build-windows-installer.mjs --inputs $inputs --output $output --compiler $iscc --bin $bin --webview2 $webView2
~~~

Adjust `$bin` and pass `--desktop FILE` to the input builder if overriding `CARGO_TARGET_DIR`. Notices use offline Cargo metadata. Keep the populated Cargo cache and regenerate notices after dependency changes. Review [Slint's desktop license](LicenseRef-Slint-Royalty-free-2.0.md) for the separate settings executable and [supplemental notices](../scripts/licenses/0.1.0/) before redistribution.

### Optional builds

Pass the switches below to [build-setup.mjs](../scripts/build-setup.mjs). Omit build steps for excluded binaries.

| Option | Effect |
| --- | --- |
| `--stage PATH` | Read the prepared `app` and `runtime` trees here. |
| `--desktop FILE`, `--tray FILE` | Use matching native binaries at the specified paths. The desktop needs `DESKTOP-NOTICES.txt` alongside its EXE. The tray needs `ivoraige-settings.exe` and `SETTINGS-NOTICES.txt` beside it. |
| `--no-tray` | Omit the tray and skip its build, settings build, copy and settings notices steps. |
| `--no-web` | Omit the browser entry. Desktop still includes the shared pages. |
| `--no-desktop` | Skip the desktop build and omit `--webview2` from both commands. Web becomes the recommended workbench if included. |
| `--no-webview2` | Replace `--webview2 $webView2` with this switch on the input command and omit `--webview2` from the compiler command. Desktop then requires an existing Evergreen Runtime. |

### Outputs and trust

The compiler writes `ivoraige-0.1.0-windows-x64-online.exe` and `ivoraige-0.1.0-windows-x64-offline.exe`. Pair the online EXE with `$inputs\channel` from the same run. Each run generates a fresh test key. The component build uses a one-hour catalog and `--test-port 19876` selects `http://127.0.0.1:19876/current.json`. Building does not start a server.

The online EXE embeds the Microsoft bootstrapper when enabled. The channel contains no Microsoft installer. The offline EXE has its own signed inventory and archives. The worker checks the selected inventory and components during staging. Ed25519 signatures provide no Windows Authenticode signature or SmartScreen reputation.

### Local checks

~~~powershell
node --test test/install-plan.test.mjs test/release-media.test.mjs test/windows-webview2.test.mjs test/windows-notices.test.mjs
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --features settings --bin ivoraige-settings
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --features maintenance --bin ivoraige-maintenance
~~~

For a full build, the following opt-in test stages the actual offline inputs in a temporary directory without launching them.

~~~powershell
$env:IVORAIGE_TEST_COMPONENTS = (Resolve-Path "$inputs\offline").Path
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --features maintenance --bin ivoraige-maintenance -- stages_real_node_archives --ignored --nocapture
~~~

## Windows Sandbox checks

Use a fresh, disconnected Sandbox per command with `<Networking>Disable</Networking>`. Run only inside the 64-bit guest as `WDAGUtilityAccount`, without an existing install, data or `IVORAIGE_DATA_DIR` override. Map only dedicated input and results directories to `C:\Input` (read-only) and `C:\Results` (empty and writable).

Copy the full EXEs as `offline.exe` and `online.exe`. Include the matching `channel` directory with `current.json` and all program archives. Use the loopback build on port 19876. Keep the original EXEs with their evidence outside the guest. Include `windows-setup-*.ps1`, `windows-workbench.ps1` and `setup-journey-windows.cs` from [test/native](../test/native/), preserving encoding. Desktop cases require a working WebView2 runtime in the guest.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-first.ps1 -Setup C:\Input\offline.exe -Results C:\Results -Language en
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-first.ps1 -Setup C:\Input\offline.exe -Results C:\Results -Language zh -NoLaunch -TestSignIn
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-first.ps1 -Setup C:\Input\offline.exe -Results C:\Results -Explorer -Language zh -Screenshots
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\windows-setup-silent.ps1 -Setup C:\Input\offline.exe -Results C:\Results -MachineDesktop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Input\windows-setup-maintenance-ui.ps1 -Setup C:\Input\offline.exe -Results C:\Results
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\Input\windows-setup-online.ps1 -Setup C:\Input\online.exe -Channel C:\Input\channel -Results C:\Results
~~~

For all 32 installation choices, run the last command in each scope with
both installers. Add `-Machine` for all users. For the offline cases, pass
`-Setup C:\Input\offline.exe -Offline` and the same matching `-Channel`
as a reference. Only the online user run exercises download faults and
incremental repairs. Inspect the application after launch separately.

Require exit code zero and `success: true` in the matching report. Inspect `stage` on failure. Keep partial results separate.

| Report | Checks |
| --- | --- |
| `first.json` | Change choices, go back, check summary, shortcuts and launch after Finish. Confirm a usable paired page, close and reopen from the actual tray. `-Explorer` double-clicks with no arguments and uses guest language defaults. Match `-Language` to the guest. With launch enabled it reopens the same EXE from new download folders, removes the desktop, verifies an idle tray, then restores the desktop. Review the Chinese component list and wizard screenshots. `-NoLaunch -TestSignIn` checks quiet completion and invokes the sign-in shortcut separately. |
| `silent.json` | Use the elevated guest account. Check unsafe destinations, both scopes, integration, uninstall and data retention. `-MachineDesktop` needs a shared runtime. |
| `maintenance-ui.json` | Open from Start and tray, remove the tray, repair desktop alone and check that unsaved edits block repair and removal. |
| `online.json` | Before catalog expiry, test missing and corrupted inputs, all eight selections, incremental transfers, Modify, repair and removal on guest loopback. |
| `online-machine.json`, `offline.json`, `offline-machine.json` | Verify the same eight selections, registry scope, payload and uninstall. The offline runs must make zero requests to the test channel. |
| `maintenance.json` | Separately follow the [two-session procedure](../docs/plan/0.1.x/evidence/windows-maintenance.md#sessions) for occupied files and cross-session use. |

Verify standard-user elevation prompts, public HTTPS delivery and installation of a missing Microsoft runtime separately.

## Windows x64 installed launchers

Use `ivoraige.exe` for the selected workbench, `ivoraige-cli.exe` for stable console and MCP commands, and `bin\ivoraige.exe` for optional PATH integration. The launchers read the active version from `maintenance\installation.json`. Use `--tray-only` on the graphical executable for an icon or `--settings` for basic settings in a tray-only installation.

~~~powershell
cargo test --locked --manifest-path installer/Cargo.toml --no-default-features --lib
cargo build --locked --release --manifest-path installer/Cargo.toml --no-default-features --bin ivoraige --bin ivoraige-cli
node test/native/windows-installed-entries.mjs installer/target/release
~~~

Use the actual Cargo release directory if overriding `CARGO_TARGET_DIR`. The [entry checks](../docs/plan/0.1.x/evidence/windows-installed-entries.md) exercise diagnostic scripts, arguments, streams and version switches. A successful `ivoraige-desktop.exe --check-webview2` confirms runtime discovery for that user. Confirm a paired, usable desktop separately. A browser launch acknowledges only the handoff to Windows. See [launch acceptance](../docs/plan/0.1.x/evidence/windows-launch-lifecycle.md).

## Preparing a production release candidate

Use a fresh Windows x64 checkout and the [component prerequisites](#windows-x64-component-inputs). The release command builds npm, portable ZIP, both EXEs and the signed channel together. For a rehearsal run the following command and use the printed Windows output path as `$windowsOutput`.

~~~powershell
node scripts/build-release.mjs --compiler $iscc --webview2 $webView2 --test-port 19876
$testPublicPem = Join-Path (Split-Path -Parent $windowsOutput) 'test-public.pem'
node scripts/verify-setup-kit.mjs $windowsOutput $testPublicPem --test
~~~

The rehearsal catalog lasts one day. Set `$windowsOutput` to the new `windows` directory printed by each build before verifying it. Independent builds have different signing keys. Use the [two-version procedure](../docs/plan/0.1.x/evidence/windows-update-channel.md) for an update test. Reduced builds accept `--no-web`, `--no-tray`, `--no-desktop` or `--no-webview2`. Omit `--webview2` when excluding WebView2 or desktop.

For a Windows build that offers a separate official plugin download, supply `--plugin-manifest FILE` with the [matching manifest and release assets](../docs/plan/0.1.x/plugin-delivery-development.md#optional-official-downloads). For 0.1.0 omit this option. No official BabelDOC or MinerU download is part of the first release. The installed app and portable ZIP share this choice.

For a production candidate use a clean, reviewed commit and a direct HTTPS `$releaseChannel` ending in `/current.json` without credentials, query or fragment. The signing environment supplies `IVORAIGE_RELEASE_KEY_FILE` and `IVORAIGE_RELEASE_PUBLIC_KEY_FILE`. Keep private keys outside source, logs, archives, CI and deployment. Verify with an independently trusted public key. Add `--registry` only to prepare a publishable npm tarball. Building publishes nothing.

~~~powershell
node scripts/build-release.mjs --channel $releaseChannel --compiler $iscc --webview2 $webView2
node scripts/verify-setup-kit.mjs $windowsOutput $approvedPublicKeyPath
~~~

To verify a single file, retain its original filename, adjacent `build-evidence.json` and `build-evidence.sig`. Replace the directory argument with the file and append `--online`, `--offline` or `--channel`. Verify [all three candidate outputs](../docs/plan/0.1.0/installation-maintenance.md#版本源码与随包指南绑定) and run the [guest checks](#windows-sandbox-checks).

## GitHub release and Pages update-channel operation

The proposed update URL is `https://kongouairlines.github.io/ivoraige/updates/windows-x64/current.json`. Deployment needs separate approval. Keep the channel URL and public key stable across versions.

1. Keep the versioned EXEs, `ivoraige-<version>-windows-x64-channel.tar`, `build-evidence.json` and `build-evidence.sig` together on the immutable release. The TAR contains signed `current.json`, signed `update.json` and program archives. Pages serves the online EXE separately. Keep the offline EXE and Microsoft standalone runtime out of Pages.
2. Set Pages to GitHub Actions. Restrict the github-pages environment to main with a required reviewer. Set `IVORAIGE_RELEASE_PUBLIC_KEY_PEM` to the independently verified public PEM. The [manual workflow](../.github/workflows/publish-update-pages.yml) verifies the tagged inputs, stages the site, waits for deployment approval and probes published files.
3. Leave `renewed_manifest` empty on first deployment. Before the 30-day production expiry, the release operator can sign an extension from the same clean checkout and immutable files. Supply the single-line result as `renewed_manifest` for the same tag. The offline EXE stays unchanged.

~~~powershell
node scripts/stage-pages.mjs --archive $channelTar --key $approvedPublicKeyPath --channel $releaseChannel --output $newSite
node scripts/renew-update-manifest.mjs --archive $channelTar --channel $releaseChannel --output $newRenewal
node scripts/stage-pages.mjs --archive $channelTar --key $approvedPublicKeyPath --channel $releaseChannel --output $renewedSite --renewed $newRenewal
node scripts/verify-pages-channel.mjs --channel $releaseChannel --key $approvedPublicKeyPath --version $version
~~~

Retain approved files for offline repair. Keep signing keys and package tokens out of the workflow. Never replace a signed release file in place. Check [Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) and [workflow configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) before publication.
