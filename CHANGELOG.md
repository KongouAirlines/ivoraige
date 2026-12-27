# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

Current `0.1.0` source line (prebuilt Releases were withdrawn on 2026-10-19 while source-first open-source usage and `0.1.x` work proceed; see [docs/plan/0.1.0/capabilities.md](docs/plan/0.1.0/capabilities.md) for verified scope).

### Added

- Rebuilt the text workbench with TXT/Markdown import, shared CLI/HTTP/SSE, local owner IPC pairing, and React pages for documents, revisions, tasks and settings. DSH profiles and named credentials persist model routing; translation tasks support fast acceptance, careful drafts, pause/resume/cancel, manual revision acceptance and rollback.
- Added language-scoped revisions, applicability checks, frozen export snapshots, source-mode export (`--content-mode source`), task/artifact retention (`abandon`, `delete-owned`, cleanup), and Markdown/JSON output from the same accepted revisions without invoking a translation model during export.
- Added MCP (`stdio` and opt-in Streamable HTTP) over the shared kernel, a local per-unit translation prompt library, and plugin/component management with anonymous public sources and locally supplied manifests.
- Added optional PDF support via the separate BabelDOC sidecar (`0.7.1+ivoraige.3`) and an opt-in experimental MinerU 4.0.10 source/replay bridge package.
- Added local npm tarball packaging (`npm run pack:npm`), isolated package smoke tests, and cross-platform CI on Windows, Linux and macOS.
- Added the v2.0 architecture, UI and API protocol baseline in `docs/requirements/v2.0/` and incremental `0.1.x` planning in `docs/plan/0.1.x/`.

### Changed

- Adopted split open-source licensing: core **LGPL-3.0-or-later**, listed business modules **MIT**, separate BabelDOC Python plugin **AGPL-3.0-only**, with DCO 1.1 sign-off for new contributions.
- Windows setup now uses single-file online and offline installers. Reopen setup to change entries, repair files or finish an interrupted registration. The portable ZIP stays separate. Removing the last workbench can restore the tray without reopening settings.
- Retired the pre-release ZIP installer and its headless controller. Use the [Windows installation guide](docs/plan/0.1.0/installation-guide.md) for the current setup.
- Tightened the supported Node.js security range to `>=24.24.0 <25 || >=26.15.1 <27`, with Node.js `26.15.1` as the default runtime and CI target across Linux, macOS and Windows.
- Archived the retired MVP as `0.0.0` on independent branch `codex/archive-mvp-0.0.0` at commit `27eec14`, replacing the old business services, CLI and tests while retaining the pinned DSH bridge/build method, requirements and evaluation material.

### Fixed

- The tray now waits for the basic settings window and ignores internal tool windows.
- Scripts that start the Windows tray or desktop with redirected output can now finish while the application stays open.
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
