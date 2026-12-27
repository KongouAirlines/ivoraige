<div align="center">

# ivoraige

**Composable translation and file-processing infrastructure for people and AI.**

Bring the tools you need into one workspace. Translate, review, and keep working with your files.

**English** · [简体中文](README.zh-CN.md)

[Get started](#get-started) · [What works today](#what-works-today) · [Where we are heading](#where-we-are-heading) · [Documentation](docs/README.md)

</div>

---

ivoraige brings separate translation and document tools into a workflow you can put together yourself. It is built for learners, students, researchers, and people who translate for the love of it—from study notes and papers to fiction and personal reading.

The goal is a shared foundation for people and AI: choose the capabilities you need, review the results, and carry your work forward across tools and output formats.

![The v1.4 watercolor workbench showing a Chinese field note, its English draft and the current paragraph marked in the directory](docs/assets/0.1.0/workbench.jpg)

*Earlier 0.1.0 development screenshot with the v1.4 watercolor UI. The sample shows the second paragraph of a field note and its manually entered English draft.*

Choose **Settings → General → Interface language** to follow your system or select English or Simplified Chinese. The home screen, projects, document import and text translation use this preference. The workbench and its separate settings window share it. Switching languages keeps your draft. If you leave the editor immediately, the discard prompt uses the language now on screen. Document languages are selected in the translation editor. On macOS, English passages use Georgia and Chinese passages use Songti SC. The workbench includes Inter for interface text and IBM Plex Mono for segment numbers.

On your first visit to Home, choose your interface language and usual translation direction. If the host offers tray preferences, you can also set startup and window behavior. Skip setup at any time and resume from Home. Opening a project, a task or a separate settings window goes directly there.

Choose **Start tour** to try the real sidebar and visit Text translation, Projects, Services and Plugins. You can skip, resume or replay the tour. **Settings → General** restores a hidden Home checklist. The separate desktop settings window sends replay requests to the already open desktop workbench.

On the checklist, choose **Try it**. An empty editor gets a sample in the source language. A saved text stays in place. Saving a service and inserting the sample make no generation requests, even with live preview enabled for new text. Select **Translate** for editable output you can copy directly. If a request is interrupted, check its task first. **Retry failed segments** preserves successful work.

The home globe highlights your translation direction. Drag it or use the arrow keys to rotate, then click a greeting or press Enter to bring it forward. Exploring the globe leaves your preferences unchanged. Choose **Settings → Appearance → Home language globe** for animated, static or off. Reduced motion turns off automatic rotation.

When adding an OpenAI model under **Services**, the catalog offers GPT-6.2 Sol and Astra and GPT-6.1 Sol and Terra. New OpenAI presets suggest GPT-6.2 Sol. Select a model to see its inherited capacity and available reasoning levels.

Use **Plugins** to see installed components. When both PDF parsers are available, the upload form selects MinerU first and lets you choose BabelDOC. Import keeps the selected engine for PDF export. The updated host accepts PDFs up to 64 MiB in the browser. TXT, Markdown and hosts without binary import retain the 7 MiB browser limit.

The welcome page, documents, tasks, review and settings share light and dark themes in the browser and the Windows desktop preview. Light mode uses an ivory workspace with lighter paper for editors and settings. Dark mode uses ivory text on a deep gray-green background. Direct results and segment review share serif reading text and stack each source segment above its translation in narrow windows. In review, the left column uses serif text for paragraph excerpts and monospaced numbers. A short brush mark identifies the current paragraph. The rounded search field accepts source text or a paragraph number such as `#3`. [Visual specification (中文)](docs/requirements/0.1.x/ui-style.md) · [Illustrated guide (PDF, 中文)](docs/assets/0.1.x/ui/watercolor-ui-spec.pdf)

## Make the workflow your own

The W02 project foundation adds persistent projects and project-scoped background imports in the WebUI. Import and open documents from their project; there is no standalone document library. Choose **Translate the entire document** to fill the blank segments of one saved translation. Click any translation to edit it. **Export current translation** includes your saved changes and unreviewed drafts. **Review tools** opens the same text for comparison, history and optional acceptance. Earlier direct runs stay available and can fill blank segments without another model request.

Open **Terms and names** to compare recurring names, places and wording across chapters. Suggestions stay local until you confirm a term for this source or the project. On the first translation you can include the heading and up to two nearby paragraphs on each side. After changing a term, preview the affected segments before starting a selective retranslation, which may incur charges. Manual edits and accepted text stay in place. [Guide (中文)](docs/plan/0.1.x/project-foundation-guide.md#术语与译名)

A declined external resume keeps the workflow paused. Retrying one branch leaves other failed branches untouched. From Text Translation, you can add the current text to a project without importing or translating it again. If you leave the page while creating a project or importing into one, a late response won't take you away from your new page. Reopen the project or its task bookmark to continue; existing unassigned tasks and `#/tasks` remain available. The ordinary translation page now works without a project, with explicit model calls, editable results and optional consented preview. Choose the service and model in the editor. In Settings, pick whether a new editor remembers your last selection or opens with a fixed service and model. Settings also defines the source and target languages for a new text; reopening a saved text preserves its language pair. Open Settings → Text translation → Preview to turn live preview on or off. It uses the open editor’s service, or the configured entry service for a fresh text before opening the editor; it has no separate model. Permission for fresh texts applies only to the matching service and language direction in this owner session, not to previously saved text. After reopening a saved text, choose New text to use the matching permission; if Settings cannot verify the service, it keeps any previous permission visible and lets you turn it off. See the [Phase 2 acceptance guide](docs/plan/0.1.x/phase2-local-acceptance.md) for supported preview connections. [Project guide (中文)](docs/plan/0.1.x/project-foundation-guide.md) · [Validation record](docs/plan/0.1.x/evidence/project-foundation-0.1.x.md). Leaving the text editor prompts before discarding unsaved text; opening Settings or Services keeps it in place.

You can still save and reopen a handwritten translation without a model. An existing unassigned document can join a project from its historical task without reimporting the file.

- **Add what you need.** Start with text and Markdown. Install optional PDF components when your workflow calls for them.
- **Select an implementation when needed.** `--format` names the document or output format; `--adapter ID` explicitly selects an installed implementation. Otherwise the highest match across compatible input views wins, and equal matches require an explicit choice. Queued work keeps the selected implementation and version, and asks you to retry if it changes. A text-only adapter does not replace the optional component required for PDF files or binary uploads.
- **Keep a hand in the result.** Compare source and translation, save drafts, accept revisions, and return to earlier work.
- **Check translation coverage.** The [project document page](docs/plan/0.1.x/project-foundation-guide.md) separates translated segments, numbers and formulas kept as written, failed segments, excluded content and empty structures. A rejected response such as a copied request, a verbatim neighboring paragraph or a damaged PDF placeholder may trigger one extra paid request. If it still fails, the original stays visible and translation continues. Use **Find a failed segment** to inspect the problem. Choose **Retry this segment** on a failed row or **Retry all failed segments** across pages. Both preserve successful translations and edits. The host combines failures from different runs into one background task. Once it starts you can close the page while the host stays running. After a host restart, resume from the saved progress. Authentication and configuration failures still stop the task.
- **Review short labels and quoted material.** Only the current segment is a translation target. The checks can miss paraphrased or partial context. Fast mode and careful mode without `fillMissing` stop on a detected bad response. Existing revisions and exports stay unchanged.
- **Choose a translation prompt.** The local [prompt library](docs/plan/0.1.0/prompt-library-guide.md) supplies a built-in default, editable copies, connection-specific bindings, and document or run overrides through CLI operations. Editing a copy creates a new version; revisions record the prompt actually used. The workbench does not yet have a prompt editor.
- **Reuse accepted translations.** Export supported formats from one frozen snapshot. Exporting does not ask a model to translate again. If another export blocks admission, the attempted export leaves no new snapshot while existing snapshots remain available.
- **Keep the original structure.** CLI export with `--content-mode source` can produce Markdown or JSON without a target language or accepted translation. For imported PDFs, it can also copy the verified managed original PDF. The default remains accepted-translation export with `--target-lang`.
- **Release work deliberately.** `abandon TASK_ID` ends a failed task's retry claim without changing its error history. `artifacts DOC_ID delete ARTIFACT_ID` removes its record and keeps file bytes by default; add `--file-action delete-owned` only when you want to remove a kernel-managed export file (external `--out` files are never eligible). Inspect `artifacts DOC_ID cleanup` after a failed file cleanup and retry the same delete request. See the [development guide](docs/plan/0.1.0/development-guide.md) for backup and recovery boundaries.
- **Back up before record upgrades.** Opening an existing store requires no bulk conversion. Ownership, cleanup or abandon writes require Records v2, prompt selection or tracing v3, projects v4, direct translation v5, and project terminology, workflow attempts or PDF tool parameters v6. A preserved direct segment, a failed-segment retry or an out-of-order direct export checkpoint requires v7. Filling gaps, copying a direct result into drafts or freezing a current translation for export requires v8. A background retry spanning multiple runs requires v9 to preserve each segment’s original settings. Starting a selective retranslation after a terminology change requires v10. Older builds reject newer stores. To roll back, restore the complete pre-upgrade SQLite and file backup.
- **Choose how to work.** Open the browser workbench or the Windows desktop preview, use the CLI, or connect an AI client to the shared kernel. [MCP guide](docs/plan/0.1.0/mcp-guide.md)
- **Correct settings errors before saving.** Invalid model compatibility values (including switches unsupported by every model API on a route) and invalid reasoning values are rejected as input errors; CLI `settings --set` rejects malformed JSON and non-object roots (such as `null` or arrays) with `INVALID_ARGUMENT` and exit code 2 in both local and remote modes.

## Get started

### Quick start from source

**Run 0.1.0 from source.** Follow the [installation guide (中文)](docs/plan/0.1.0/installation-guide.md). The previous Releases and their attachments have been withdrawn; prebuilt downloads will return in a later release. The source repository is public.

Use Node.js **26.15.1** with npm by default (`.node-version`). Node 24 is retained only for compatibility; the supported range remains `>=24.24.0 <25 || >=26.15.1 <27`. Later stable patches within either supported major are suitable for source use; Node 25 and future majors are outside the current supported range. CI uses Node.js 26.15.1 on the [platforms affected by each change](CONTRIBUTING.md#continuous-integration). Full runs cover Linux, Windows and macOS. The DSH bundle targets Node 26. Windows portable builds require the official fixed Node.js 26.15.1 executable and its matching license.

Windows x64 source builds require the MSVC C++ x64 tools and a Windows SDK. The build produces the Node-API v8 owner module at `dist/host/win32-x64/ivoraige.node`. Windows-enabled npm tarballs and portable ZIPs bundle this module so installation and owner IPC can run without PowerShell 5.1, PowerShell 7 or a local compiler. See the [development guide](docs/plan/0.1.0/development-guide.md) and [owner control guide](docs/plan/0.1.x/host-control-guide.md).

1. Create a project and import a TXT or Markdown file.
2. Choose a target language and translation service, then translate the document. You can also enter the text yourself.
3. Edit any segment and save it with **Save** or **Ctrl/Cmd+Enter**. Export the current translation directly. For an accepted-only file, choose **Accepted translation** in the review tools.

For configuration, debugging, and contributing, see the [development guide](docs/plan/0.1.0/development-guide.md). Detailed guides are currently mostly in Chinese.

Run `ivoraige setup` in a terminal to keep or choose languages and a default service. Review the changes before saving. The sample translation requires separate confirmation. Use `/back` or `/skip` to go back or leave. If a connection was saved without its key, rerun `ivoraige setup`, choose **Finish** for that connection, and verify its address before entering the key.

With a default service selected, run `ivoraige text "The train is on time."` or pipe UTF-8 text to `ivoraige text`. The source and task stay in the local data directory. Only the complete translation goes to stdout. To retrieve a result without submitting again, use `ivoraige text --task ID`.

Use `ivoraige web` to open or re-pair the browser and `ivoraige serve` for a host without a browser. Both accept the same `--store FILE`. With a local npm install use `./node_modules/.bin/ivoraige web`. For a wizard installation on Windows, open `ivoraige.exe` or use the stable `ivoraige-cli.exe` for CLI and stdio clients.

The launcher pairs the local browser with a one-use URL fragment; copying the plain server URL does not grant access to documents or settings. CLI commands attach to the resident owner selected by `--store` (or the default data directory), and stdio MCP requires that owner. `--url` only checks its HTTP origin; it is not a standalone remote connection. Relative CLI `--path` and `--out` values are resolved from the caller’s working directory before being passed to the owner. Attached CLI tasks do not support `--json-events`; poll `task` instead. With MCP installed, copy the stdio configuration from setup, tray settings or the paired workbench. Keep the host running. HTTP MCP is off by default. Enable it for this session from the paired workbench, the tray or `serve --mcp-enabled`. Interrupting an attached request stops its wait without stopping the owner or proving that submitted work was rolled back. Single-frame and chunked replies share a 30-second delivery deadline after business processing finishes. A stalled delivery closes the connection without replaying the operation. See the [local owner guide](docs/plan/0.1.x/host-control-guide.md) for startup, authentication, cancellation, drain and exit behavior.

Use `ivoraige host observe --store FILE --json` for a read-only status check. It starts no owner and creates no database. `host summary` adds task counts and HTTP MCP status without document names. The [optional Windows tray](tray/README.md) reads this summary without starting Node or opening a view. A clock marks activity and a red diamond flags a problem. Hover for counts, HTTP MCP status and the last check time. If the tray confirms that the previous owner exited, choose Start or open a workbench to recover. Refresh alone never restarts it. `ivoraige host exit --wait --store FILE --expected-generation ID --json` checks the original process, ownership and cleanup receipt. Plain `host exit` returns on acceptance.

On Windows x64, both the local npm package and portable ZIP can launch separately supplied desktop and tray programs. Use `ivoraige tray --binary FILE --data-dir DIR` for the tray alone or `ivoraige desktop --binary FILE --data-dir DIR` for a window. Use `ivoraige.cmd` in the ZIP. Supply only a matching executable you trust. The tray can enable or disable HTTP MCP for the selected running owner. See [optional Windows entries](docs/plan/0.1.x/host-control-guide.md#optional-windows-entries).

The [Windows setup wizard](installer/README.md) is available for local testing as a single online or offline EXE. Choose who will use ivoraige and where to install it. Desktop and tray are selected by default. You can also choose the browser workbench, run without the tray, or clear all three for command-line use. Choose shortcuts, sign-in and PATH separately. Click **Finish** to close setup and open the selected workbench, or uncheck **Open ivoraige** to open it later.

The [component build](installer/README.md#windows-x64-component-inputs) includes a private runtime and CLI. The full offline build carries the Microsoft WebView2 installer for desktops that need it. The installed and portable builds include a private package manager for offline plugins. PDF engines are delivered separately. The [Windows plugin test](docs/plan/0.1.x/evidence/windows-plugin-delivery.md) uses an independent adapter, engine and model bundle. Use `ivoraige.exe` to reopen the workbench or `ivoraige-cli.exe` for CLI and MCP clients. A tray-only installation offers **Basic settings** from the icon.

To change components or repair files, select **Modify** in Windows **Installed apps**. You can also open the maintenance page from the tray. For offline changes, reopen the full installer and select the original scope. Save edits and let running tasks finish. Uninstalling keeps your data. The older Slint preview uses a separate layout. Source checkouts, npm and portable ZIPs have no default update channel.

For a wizard installation, use the workbench or tray to check for updates. You can also run `ivoraige-cli.exe update check`, then `update download` and `update install`. A newer offline EXE can upgrade the same copy. Setup keeps your component choices. Machine-wide changes require administrator approval. Back up your data before returning to a previous program version through **Modify**. To repair an older version after rollback, open its full offline EXE. The [Windows update guide](installer/README.md#update-or-return-to-a-previous-version) covers scheduling, offline use and recovery.

Add `--launch` to the tray command to use graphical startup preferences. The workbench and tray share **Settings → General**. Use `--tray-only --no-host` for an icon without a new owner or window.

Before manually replacing a source or portable copy, save edits and stop the original owner with a checked exit. A status reading cannot reserve the store for an update. Keep each version in a separate directory until all processes using it have exited. See the [host control guide](docs/plan/0.1.x/host-control-guide.md) for upgrade and recovery precautions.

On Windows, open the shared welcome page in a Tauri 3/Wry window from a built source checkout with `npm run desktop`. Its first build requires Cargo, MSVC C++ build tools, a Windows SDK and WebView2. On Home, choose a file, select its destination, and confirm the import. Choose **后台导入** to run an independent import in the background. Home animation and theme are in **设置 → 外观**. Closing a window leaves the owner and accepted tasks running. Reopen the same data directory to check the task before submitting more work. Save your edits before closing the desktop preview. [Desktop launch and recovery](docs/plan/0.1.x/host-control-guide.md#windows-desktop-preview)

In the macOS desktop source preview, **⌘Q** offers to stop the background host or quit only the desktop. If shutdown is blocked or cannot be confirmed, the workbench stays open and shows what you can do next. [macOS desktop quit](docs/plan/0.1.x/host-control-guide.md#macos-desktop-source-preview)

If the desktop browser opener fails, the launcher reports a warning but keeps the local owner running for CLI/MCP. Re-run the launcher from a browser-enabled session to pair the workbench. Sandboxed Linux browsers may be unable to read the private pairing file; this desktop path remains unverified. See the [host control guide](docs/plan/0.1.x/host-control-guide.md#browser-opener-limits).

### Optional PDF and source plugins

For PDF workflows, prepare the optional Windows development environment using the [PDF development guide (中文)](docs/plan/0.1.0/pdf-development.md), then follow the [PDF guide (中文)](docs/plan/0.1.0/pdf-guide.md). The default online component source currently has no downloadable Release.

- **Derived BabelDOC 0.7.1+ivoraige.3 runtime & Pillow 13.0.0.** The matching PDF sidecar requires the explicitly derived **BabelDOC 0.7.1+ivoraige.3** source bridge, with parser resource limits enabled and a narrow same-baseline ASCII underscore line guard. The stock 0.7.1 wheel cannot supply location-safe replay callbacks. Earlier 0.6.4, `0.7.1+ivoraige.1`, and `.2` bindings remain readable, but translated-PDF replay requires re-import and explicit revision reconciliation. See the [build and migration guide](docs/plan/0.1.x/babeldoc-0.7.1.md). The derived wheel runs on Linux x64/glibc 2.34. The [Windows x64 component test](docs/plan/0.1.x/evidence/windows-pdf-component.md) covers offline capture and replay of a synthetic page. Distribution clearance and macOS packaging are pending. The PDF runtime lock requires **Pillow 13.0.0**—reinstall the full lock and rebuild frozen components (editing a lock or historical snapshot does not update an installed executable; see [Pillow 13.0.0 evidence](docs/plan/0.1.x/evidence/pillow-13.0.0.md)).
- **Language routing (`en` ↔ `zh`).** The source sidecar routes declared `en` PDF sources to `zh`/`zh-CN`/`zh-Hans`, and declared `zh`/`zh-CN`/`zh-Hans` sources to `en`. Select the real source language; the app does not detect it. Chinese-to-English PDF rendering is an implemented candidate pending real BabelDOC and Mac visual verification, and requires the matching source sidecar (existing installed components may still accept English only). Source-mode PDF export copies the verified original without a target language.
- **Capture inventory, placeholder limits, and layout policies.**
  - New BabelDOC PDF imports show captured units, translation callback requests, retained units without callbacks, audited lines, and empty units in the workbench and frozen JSON summary. These are source inventory counts, not proof that all original text was captured or translated; audited lines and empty units can overlap with retained units.
  - When a new PDF import reaches the placeholder alignment search limit, it keeps available formula payloads or visible placeholder tokens and records a warning. Existing bindings are unchanged; this does not verify page layout.
  - New PDF captures pin the `fit-box-v1` layout-fit policy: replay can reuse a dry-run box together with its scale after rechecking available space, then runs BabelDOC's normal fit checks. New captures also record the `ascii-alnum-base-v1` policy, keeping a clearly identified low underscore between nearby, same-style horizontal ASCII letters or digits with its word during temporary line splitting without moving glyphs or sorting text globally. Earlier engine bindings require re-import for translated PDF replay; metadata is not silently upgraded, and visual layout still requires review.
- **PDF Markdown export and link validation.**
  - PDF Markdown export shows captured headings at one unranked section level and keeps extracted symbols, identifiers, and unresolved placeholder tokens visible as literal text. Document and section titles flatten line breaks (including Unicode line and paragraph separators) to spaces. Other captured units remain paragraphs; the export cannot recover missing text, table cells, figures, or accurate heading levels. Leading spaces and tabs (including mixed prefixes) stay visible prose instead of creating code blocks.
  - Recognized links keep their visible labels and navigation targets, including URLs and `www` addresses adjacent to identifiers, angle-bracketed URLs with trailing address characters, quoted email addresses with ASCII or Unicode punctuation inside or outside the quotes, and IPv6 hosts; prose escapes do not become part of the address. Email validation covers the complete candidate (ASCII dot-atom local parts and DNS/Unicode/Punycode domains separated by ASCII dots, with IDNA domain normalization and URI-encoded delimiters in local parts). Invalid `www` candidates and unsupported or invalid email candidates remain plain text instead of falling back to a shorter mailbox. See the [PDF guide](docs/plan/0.1.0/pdf-guide.md) for supported syntax and boundaries.
- **Quota and local diagnostics.** Component installation and document tasks share a bounded background-job quota: a queued document task waits for installation to finish, while an installation requested during active document work reports a conflict so you can retry. PDF failures retain bounded local diagnostics when using the matching source sidecar; public errors omit the diagnostic traceback. See the [PDF development guide](docs/plan/0.1.0/pdf-development.md).
- **Opt-in MinerU 4.0.10 & independent source plugins.**
  - For a PDF containing scans and selectable text, use MinerU with automatic per-page OCR. It also checks large images for missed paragraphs alongside selectable text. For tagged PDFs, the flash parser checks for paragraphs spanning columns and splits them only when the text and layout agree. Check **Import notes** for possible overlaps, adjusted figures, rotation, scan straightening, structural repairs, images only or OCR. Translate the document, edit any individual passage, then export the current translation without accepting each segment. The PDF renderer uses the frozen text and the original layout from the same import. All exports run without translation calls.
  - The opt-in bridge requires local MinerU 4.0.10 and DocVortex 0.6.21. New imports support protected inline styles, links, formulas, nested lists, dotted contents entries and simple table cells. For a reliably aligned grid, an invalid cell keeps its original value and the reader shows its position. A date such as `6 February 2026` can be written as `2026-02-06`. On export, tables with spare room can use larger type and wider row spacing inside the original bounds, including tables with grouped headings. Ambiguous tables can retain the source image. On Chinese text, the renderer tries to keep punctuation and numbers together within the same column and line count. Check narrow columns, scientific notation and typography. The [PDF guide](docs/plan/0.1.0/pdf-guide.md) covers model assets, optional structural repair, and compatibility with older bindings.
  - When a row breaks across pages, MinerU can join the two parts if the repeated headings, layout and row contents agree. The bilingual table shows the printed page numbers. Use **Find kept value** to locate a protected cell and **Edit translation** to update the table. Markdown and JSON keep the row together. PDF export repeats the translated headings and puts each value back on its page. Uncertain matches stay separate.
  - On new imports, automatic OCR can separate joined numeric columns in scanned tables and locate labels on clear, light diagram backgrounds. Check the recovered values and filter **Translation checks** by **Recognized figure label**. Single-page tables show merged cells. The parser can also restore column order, protect a formula with its subscripts and join a sentence across two pages. Keep the `<f0>` page break between the two parts when editing. Uncertain labels stay in the image. Update the entire MinerU bridge before importing. Older bridges cannot replay these new bindings.
  - Open **Translation checks** in the project document to compare suspect numbers, units, formulas or untranslated passages. With the MinerU bridge you can select an area on the original page and recognize it locally. Only an explicit retranslation uses the model. Save a suggestion as a separate draft or discard it. Check the latest exported PDF for layout warnings. These hints add no review requirement.
  - Independent local source plugins use the stopped-host `ivoraige-plugins` recovery entry. The MinerU MIT bridge is packed separately from the core; native runtimes and models are not included. See [offline plugin installation](docs/plan/0.1.0/installation-guide.md#offline-independent-source-plugins) and the [P05 development notes](docs/plan/0.1.x/plugin-delivery-development.md).
  - For the optional independent BabelDOC source/output package `0.1.1` (for engine `0.7.1+ivoraige.3`), see [setup and compatibility](plugins/babeldoc/README.md). Runtime preparation and PDF quality limits remain separate.

## What works today

In **Services → Models**, choose **Test translation** next to any saved model. Select a direction, read the public example, then choose **Send sample**. Only that service receives the example. Your default service, draft and task history stay unchanged. The request counts toward any usage limits or charges set by the provider.

The optional [Index-Translate preset](docs/plan/0.1.0/settings-guide.md#index-translate) saves a keyless connection locally. A translation request sends text to bilibili.

**First formal source version: `0.1.0`.** Features and the interface are still evolving.

| Area | Available scope |
| --- | --- |
| Text & Markdown | Import, translation tasks, manual review, and Markdown/JSON export. Markdown supports a documented subset. |
| PDF · optional | Native-text English→Chinese and Chinese→English PDF routes in the matching source sidecar, with source-page references and frozen PDF/Markdown/JSON export; Chinese→English layout awaits real-engine verification. |
| Saved work | Persistent documents, revisions, tasks, and export snapshots. |
| Access | Local browser workbench, optional Windows desktop source preview, CLI, HTTP/SSE, and MCP over stdio or Streamable HTTP. |
| Platforms | The Node.js kernel has been tested on Windows, Linux, and macOS. PDF development setup has been verified on Windows x64; prebuilt downloads are currently unavailable. |

These capabilities describe the `0.1.0` source. You can build a local npm tarball yourself. Component management supports anonymous public sources and local manifests, but the previous default Release has been withdrawn. In the workbench, open Plugins and select the component you need.

Scanned PDF OCR, bilingual PDF output, EPUB, Zotero integration, and general file-processing utilities are future work. Online models receive the text you translate and may charge your provider account. A local workbench does not imply fully offline or free translation. See [capabilities and limits (中文)](docs/plan/0.1.0/capabilities.md).

Hosts with settings expose [first-run progress](docs/plan/0.1.0/settings-guide.md#首次使用进度) per data directory. Entry-specific steps are separate. A successful direct translation counts across entries, even after a restart.

### Adapter availability and readable outputs

Missing source components are classified from declared formats and compatible input kinds without executing their matchers. Export discovery and admission share the source-view compatibility check: outputs with `requiredViews` need the document's bound source adapter, compatible implementation/schema versions, and declared projection methods. Missing components return `COMPONENT_MISSING`; incompatible bindings/projections return `PRECONDITION_FAILED` before creating a snapshot or task. Global output formats describe installed capabilities; document `availableOutputs` and state summaries describe that document's pinned source. `exportDocument` is available when its services and at least one output in a supported content mode are available. Outputs with `requiredViews: []` remain usable without Parse. A component withdrawn after successful admission can still fail execution; the failed task keeps its snapshot for retry. Public input format lists canonicalize `markdown` to `md`. Readable JSON/Markdown exports require an explicit source `readableText` projection; TXT and Markdown declare identity projection, while binary outputs with no requested views remain independent of source projection. Output enumeration and selection share one availability rule and accept an optional content mode: disabled/failed outputs stay unavailable; an unavailable output may explicitly allow a mode through `canRunUnavailable`. Explicit output versions must be nonempty strings; omitted versions retain the `unversioned` compatibility value.

Explicit in-process output version pins are checked before export admission and again at execution. Resume validates the remaining outputs against the frozen snapshot's binding, source provenance, mode, and saved adapter/version before changing a paused/failed task to queued; already completed artifacts keep their checkpoints without needing their former output adapter. Source imports consistently exclude unavailable, disabled, and failed adapters from discovery, automatic/explicit selection, and queued execution.

### Shared artifact file identity

Physical managed-file deletion counts references through file symlinks by their complete canonical target, including aliases in another directory or with a different filename. An unresolved dangling file symlink prevents physical deletion conservatively. Record-only deletion still retains bytes and does not require filesystem identity. Directory aliases and actual filesystem case sensitivity remain supported; external output files and symlink paths themselves are not authorized for managed deletion. The existing boundary against concurrent external replacement is unchanged.

Managed cleanup also succeeds when the file disappears during ownership checks, digest reading, or deletion; permission, ownership, and changed-byte errors remain retryable failures.

If another artifact path cannot be inspected (for example, revoked directory permissions or a dangling symlink), physical deletion returns `CONFLICT` with the blocking document/artifact IDs and recovery guidance. Restore access or repair the link and retry, or remove the blocking record with the default retain action. Both files remain untouched until the shared-reference check succeeds.

### Task reads in composed hosts

In-process hosts can register operations once and expose them through optional CLI, REST, and MCP entries. The workbench refreshes state as operations change, and artifact reads share ownership and size limits. See [composition usage](docs/plan/0.1.0/development-guide.md#p04-operation-and-entry-composition) and [P04 evidence](docs/plan/0.1.x/evidence/foundation-p04.md).

For task-admitting or long-running operations, generic CLI `call` needs a resident owner selected by the same store, or a caller-supplied app. A self-owned temporary host rejects the call before creating work. Use the existing local CLI aliases to wait for task completion and receive its final exit code.

`delete-owned` requires resource access and export services. If either is unavailable, it returns `COMPONENT_MISSING` before changing the artifact record or creating a cleanup marker; record-only deletion still works with Records alone. MCP lists registered tools while required services are absent, and invocation returns `COMPONENT_MISSING` until they become available. `events: false` disables state streams while retaining the authenticated `/api/events` task stream. Attached CLI task events are not yet streamed; use task polling. The `components`, `exportDir`, and `maxArtifactBytes` options require a store.

Operations may mount before Records and Tasks. After those services finish mounting, immediate task reads and waits use the Records service present when the request begins; each wait keeps that store through its final read. Missing required services still report `COMPONENT_MISSING`, and default `createApp` mounting remains supported.

### MCP request cancellation

Disconnecting an MCP HTTP task poll releases its subscription and leaves the persistent task running. Concurrent polls remain independent; closing the endpoint stops its outstanding requests.

## Where we are heading

The first 0.1.x UI milestone connects the shared welcome page to document import and task recovery. It has been exercised in the browser and in the Windows source preview. The WebUI continues as an independent entry. Desktop support expands as each page and platform is verified. [Implementation and platform evidence (中文)](docs/plan/0.1.x/evidence/desktop-welcome-0.1.x.md)

1. **Projects, standalone translation and settings advance in parallel.** Projects will track document and task membership. The translation page will support work without a project. Settings will add navigation, model connections and preview controls.
2. **Bring documents, review and output into projects.** Adding a document to a project should carry its source and revision history with it. Document-level export and recovery of earlier tasks by ID remain part of the migration.
3. **Extend project workflows.** Saved workflows, reusable templates and partial reruns follow once project membership and records are in place. [Page-by-page roadmap (中文)](docs/plan/0.1.x/desktop-ui-roadmap.md#页面迁移与功能改造同步交付)

Optional formats and file-processing tools, richer review and integrations such as KT and Zotero progress on their own dependencies. Installing ivoraige inside DSH is a lower-priority option under consideration. [0.1.x work packages (中文)](docs/plan/0.1.x/work-packages.md) · [Earlier 0.1.0 roadmap (中文)](docs/plan/0.1.0/roadmap.md)

## Explore and contribute

[Using the workbench (中文)](docs/plan/0.1.0/workbench-guide.md) · [Model, connection and runtime settings (中文)](docs/plan/0.1.0/settings-guide.md) · [Development](docs/plan/0.1.0/development-guide.md) · [Issues](https://github.com/KongouAirlines/ivoraige/issues)

Tell us what you are trying to translate or process, where the workflow gets in your way, and which tools you would like to combine. Reproducible reports and original or shareable samples are especially useful.

Maintainers can use [Codex issue triage (中文)](docs/plan/0.1.x/issue-triage.md) to suggest existing labels and possible duplicates through the OpenAI API. Duplicate suggestions require human judgment; issues are never closed automatically.

Sample-library development lives in the access-restricted private repository [translate-source-lib](https://github.com/KongouAirlines/translate-source-lib). See [repository responsibilities and verification guidance (中文)](docs/plan/0.1.x/sample-library.md) for its merged baseline, authorized sample use, and the distinction between sample checks and actual ivoraige execution. External contributors can first describe the problem, public source, and license in an issue; do not upload private document text.

Developers with an authorized sample-library checkout can run the documented offline integration smoke. It creates original Markdown, manual revisions, and frozen JSON exports, verifies restart replay, and checks the exports with samplelib. It does not run a translation model, PDF engine, or OCR.

See [contribution guidance](CONTRIBUTING.md) and [security reporting](SECURITY.md). The core uses **LGPL-3.0-or-later**; the business modules listed in [LICENSE](LICENSE) use **MIT**. The optional BabelDOC Python plugin uses **AGPL-3.0-only** and is packaged separately. Contributions require DCO sign-off.

Built with Cordis and DSH, with optional BabelDOC support. See [third-party acknowledgements](THIRD_PARTY.md).
