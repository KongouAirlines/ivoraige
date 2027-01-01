# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.1.1 (unreleased)

The first public release targets Windows x64. Start with TXT or Markdown. For PDFs, install MinerU from **Plugins**. The main downloads contain no PDF engine or models. Version 0.1.0 was an unpublished upgrade baseline.

### Added

- Choose the desktop, browser workbench, tray or CLI in a single Windows installer. The offline EXE includes the optional WebView2 installer. The online EXE downloads the components you select. The portable ZIP runs the browser workbench and CLI without installation.
- Create projects, import TXT and Markdown, save terminology and review translations. Draft by hand or configure a translation service. Pause and resume translation tasks, edit drafts and restore earlier revisions.
- Export drafts or accepted translations to Markdown and JSON. Replay an export from its saved snapshot without calling the translation service again.
- Find plugins by name, purpose, category or installation status. Install the separate MinerU adapter on Windows x64 and confirm the runtime and model downloads. Use Basic for tables, formulas and scans, or Flash for a quick text preview. Rebuild a translated PDF with the matching engine.
- Update a managed plugin or switch back to the previous version kept on this computer. Restart ivoraige to apply the change. Back up the matching runtime before removing a plugin.
- Use the CLI, browser, desktop and MCP with the same data.

### Changed

- Reopen setup or use **Modify** in Windows **Installed apps** to change components or repair an installation. Uninstalling keeps your projects, settings and plugins. See the [installation guide](docs/plan/0.1.0/installation-guide.md) for backups and upgrades.
- The [source build](README.md#quick-start-from-source) uses Node.js 26.15.1 by default. Supported Node.js versions are `>=24.24.0 <25 || >=26.15.1 <27`. The Windows x64 npm package includes the native host.

### Fixed

- The tray waits for the basic settings window and ignores internal tool windows.
- Scripts that start the Windows tray or desktop with redirected output can finish while the application stays open.
- When a previously available export plugin is missing, the CLI explains how to restore it, including when connected to a running workbench.

## [0.0.0] - 2026-10-03

MVP (M0–M4) historical implementation, retired and archived on `codex/archive-mvp-0.0.0` (commit `27eec14`).

### Added

- Text translation loop with configurable per-stage models (term building vs. body translation).
- Term candidate extraction from designated corpora, with provenance, confirmation workflow, and shared/project library composition.
- Accepted-revision storage with reuse: unchanged reruns and additional export formats perform zero new body-translation calls.
- PDF output via fixed BabelDOC adapter replaying accepted revisions (validated on MuMax3 sample pages 1/2/4); Markdown and JSON exports from the same revision set.
- Simplified CLI: `list`, `status`, `accept-drafts` batch version selection, reusable configuration.
- Requirements baseline v1.0 (44 feature items, F-01–F-44) with priorities, tool candidate pool (83 entries), and source records.
- ADR-0001 runtime selection: Cordis + DSH vendored model modules.
- Term-applicability amendment (amendments/0001): scope dimension orthogonal to library ownership.

### Known limitations

- PDF path limited to the fixed engine and configuration; not a general-purpose arbitrary-PDF tool.
- Explicit revision acceptance required; automatic version selection and a second parser integration pending.
- No Web UI, no external dictionary integration yet.

[0.0.0]: https://github.com/KongouAirlines/ivoraige/tree/27eec146ad8e35032d6e8a23d144164d50b823fd
