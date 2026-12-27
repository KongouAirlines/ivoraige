<div align="center">

# ivoraige

**Composable translation and file-processing infrastructure for people and AI.**

**English** · [简体中文](README.zh-CN.md)

[Get started](#get-started) · [What works today](#what-works-today) · [Where we are heading](#where-we-are-heading) · [Documentation](docs/README.md)

</div>

Bring in a study guide, a paper or a chapter of a novel. Write a translation yourself or connect a service for a first draft. Save names and terms as you review so you can use them again in the next chapter. Exporting reads your saved work without sending the text to a model again.

![A Chinese field note and a handwritten English draft, with the current paragraph marked in the sidebar](docs/assets/0.1.0/workbench.jpg)

*Earlier 0.1.0 development screenshot with the v1.4 interface.*

## Get started

Version `0.1.0` is in preparation. Previous GitHub downloads have been withdrawn. You can [run the source](#quick-start-from-source) now. If you have a trusted local build, use the entry that matches it.

| What you have | Where to start |
| --- | --- |
| Windows x64 online or full offline installer | Double-click the EXE. Choose who will use it, where it goes, the entries you want and the shortcuts to create. The online installer needs its matching download site. Use the full offline EXE without a connection |
| Windows x64 portable ZIP | Extract it into its own folder. Run `ivoraige.cmd` for the browser workbench or `ivoraige.cmd help` for commands |
| Locally built npm package | [Install in a project](docs/plan/0.1.0/installation-guide.md#自行构建本地-npm-包) and run `./node_modules/.bin/ivoraige web` (`.\node_modules\.bin\ivoraige.cmd web` in PowerShell). Use `ivoraige web` for a global install |

The Windows installer selects the desktop and tray by default. You can choose the browser workbench, use just the tray, or clear all three for the CLI alone. Only the desktop requires WebView2. The standard full offline build includes Microsoft's optional runtime installer. If you select **Open ivoraige**, the wizard closes when you click **Finish**, then the program starts.

In the installation folder, `ivoraige.exe` opens the graphical entry and `ivoraige-cli.exe` handles commands and MCP. For changes or repairs, select **Modify** in Windows **Installed apps**. For offline maintenance or an interrupted first install, reopen the matching full installer and choose the original scope. Uninstalling keeps personal data. Portable builds also store work outside the application folder. Back up your data separately from the ZIP. See [data and updates](docs/plan/0.1.0/installation-guide.md#数据与更新).

### Quick start from source

Use Git, Node.js **26.15.1** and npm. Windows x64 builds also need the MSVC x64 C++ tools and a Windows SDK. Text and Markdown work without Python or a PDF engine.

```sh
npm ci
npm run setup:dsh
npm run build
npm start
```

Run these commands in the repository root. The last command opens a browser. For the CLI, run `node src/cli.mjs help`. The [development guide](docs/plan/0.1.0/development-guide.md) covers compatible runtimes, isolated tests and packaging.

## Make the workflow your own

1. **Start with text or a project.** Paste a passage into **Text translation**, or create a project and import a TXT or Markdown file. You can skip the tour and resume it from Home.
2. **Choose how to translate.** Write a draft by hand or add a connection under Services. Review the public sample before sending a trial. An online service receives the content you send and may charge for it. Check the endpoint and settings before using sensitive files.
3. **Review and export.** Edit a passage in the project document and save it. Choose **Export current translation** for the draft or **Accepted translation** in the review tools. An export uses a snapshot of the work at submission. Later edits appear in your next export.

[Workbench](docs/plan/0.1.0/workbench-guide.md) · [Services and settings](docs/plan/0.1.0/settings-guide.md) · [Prompt library](docs/plan/0.1.0/prompt-library-guide.md)

### Optional PDF and source plugins

PDF engines are optional. For a trusted BabelDOC package, open **Plugins → BabelDOC → Choose TAR file** and select **Install from file**. Save your work, quit ivoraige completely and reopen it. Check for **Ready** before importing a PDF. There is no public plugin download yet.

Keep the original and the matching plugin package. Rebuilding a translated PDF requires the same engine and source mapping. See the guide for supported languages, scanned pages and MinerU setup.

MinerU can preserve isolated equations as images in the translated PDF. Check the exponents on the indicated pages. [Formula recovery and limits](docs/plan/0.1.0/pdf-guide.md#独立公式).

[PDF guide](docs/plan/0.1.0/pdf-guide.md) · [Independent source plugins](docs/plan/0.1.0/installation-guide.md#offline-independent-source-plugins)

## What works today

- **One workspace.** The CLI, browser, desktop and [MCP](docs/plan/0.1.0/mcp-guide.md) can use the same data directory. Browser and HTTP clients need pairing. Keep pairing links private. Quitting the tray and stopping the background service are separate actions. See [entry and background controls](docs/plan/0.1.x/host-control-guide.md).
- **Projects and exports.** Work with project documents, terminology, resumable tasks and saved revisions. Available exports include Markdown, JSON and PDF, depending on the source and adapter. If an engine is missing, check the saved results before restoring the plugin.
- **Local data.** Before upgrading or moving your files, save open drafts, stop the service using the database and back up the database, settings and managed originals together. Rolling back the application leaves your data at its existing version.

See [capabilities and limitations](docs/plan/0.1.0/capabilities.md) for details. Most linked guides are in Simplified Chinese.

## Where we are heading

The first release cycle focuses on installation, maintenance, updates, uninstallation and independent plugins on Windows. The [0.1.x roadmap](docs/plan/0.1.x/rollout.md) covers Cordis and DSH integration, independently selectable entries, additional formats and integrations with other tools.

## Explore and contribute

[Open an issue](https://github.com/KongouAirlines/ivoraige/issues) with what you tried and what happened. Share only original or authorized examples. Remove private text and credentials. See [contributing](CONTRIBUTING.md) for DCO sign-off and [security reporting](SECURITY.md) for private disclosures.

The core uses **LGPL-3.0-or-later**. The business modules listed in [LICENSE](LICENSE) use **MIT**. The separately packaged BabelDOC Python plugin uses **AGPL-3.0-only**. See [third-party acknowledgements](THIRD_PARTY.md).
