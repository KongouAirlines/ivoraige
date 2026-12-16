# Windows installation preview

Build on Windows x64 with the repository's Node and MSVC toolchains, a Rust toolchain with Cargo (tested with 1.100.1), and the normal development dependencies. Use a private test directory as TEMP and TMP. The integration commands briefly display setup and real tray icons. Its startup probe writes a volatile HKCU preference key for a fresh randomized test domain and removes it on normal exit. It does not register a login item.

```powershell
node scripts/build-windows-host.mjs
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

## Using a test kit

Keep `ivoraige-setup.exe`, `setup.json` and `tools` together. Start the executable for a bilingual Slint window. Choose an available workbench or tray only, select optional components and review the paths. Setup lists complete local combinations first and also probes the configured catalog. This build uses an ephemeral Ed25519 key and a reserved invalid HTTPS origin. Local media works without a website. There is no production download channel.

The installed copy of `ivoraige-setup.exe` opens maintenance. For changes and repair, enter the original `media` directory and refresh. Reapplying a selection stages clean files. Rollback and removal need no media. Keep application and data directories separate. Quit all copies of the app before maintenance. The launcher `ivoraige.cmd` runs `ivoraige-setup.exe --launch`, which opens the active native tray. A login shortcut created through the managed tray uses the same executable and switch. For a one-time launch override use `--launch --tray-only --no-host`.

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

See [test evidence and remaining release criteria](../docs/plan/0.1.x/evidence/managed-update-0.1.x.md).
