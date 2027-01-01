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

The first planned public application release is `0.1.1` for Windows x64. Check [GitHub Releases](https://github.com/KongouAirlines/ivoraige/releases) for official files. If no `0.1.1` files are listed, you can [run the source](#quick-start-from-source). `0.1.0` was an unpublished upgrade baseline; the old preview downloads were withdrawn.

| What you have | Where to start |
| --- | --- |
| Full offline EXE (recommended) | Double-click to choose the user scope, folder, features and shortcuts. Includes the optional Microsoft WebView2 installer |
| Online EXE | Downloads the selected components during setup. If the download service is unavailable, use the full offline EXE |
| Portable ZIP | Extract it into its own folder. Run `ivoraige.cmd` for the browser workbench or `ivoraige.cmd help` for commands. There is no Windows installation step |

Windows may display **Unknown publisher**. Verify the source of the installer and compare its SHA-256 hash with the one in the release notes before running it.

Setup selects the desktop and tray by default. You can choose the browser workbench, use just the tray, or clear all three for the CLI alone. Only the desktop needs WebView2. If you select **Open ivoraige**, the wizard closes when you click **Finish**, then the program starts.

The desktop uses WebView2 with Microsoft Defender SmartScreen enabled by default. When enabled, SmartScreen collects and sends user information to Microsoft. See the [Microsoft Privacy Statement](https://aka.ms/privacy) and the [SmartScreen section of the Microsoft Edge Privacy Whitepaper](https://learn.microsoft.com/en-us/microsoft-edge/privacy-whitepaper#smartscreen).

In the installation folder, `ivoraige.exe` opens the graphical entry and `ivoraige-cli.exe` handles commands and MCP. For changes or repairs, select **Modify** in Windows **Installed apps**. For offline maintenance or an interrupted first install, reopen the matching full installer and choose the original scope. Uninstalling keeps personal data. Portable builds also store work outside the application folder. Back up your data separately from the ZIP. See [data and updates](docs/plan/0.1.0/installation-guide.md#数据与更新).

### Quick start from source

Use Git, Node.js **26.15.1** and npm. Windows x64 builds also need the MSVC x64 C++ tools and a Windows SDK. Text and Markdown work without Python or a PDF engine.

```sh
npm ci
npm run setup:dsh
npm run build
npm start
```

Run these commands in the repository root. The last command opens a browser. For the CLI, run `node src/cli.mjs help`. For local npm builds, see the [installation guide](docs/plan/0.1.0/installation-guide.md#自行构建本地-npm-包). The [development guide](docs/plan/0.1.0/development-guide.md) covers compatible runtimes, isolated tests and packaging.

## Make the workflow your own

1. **Start with text or a project.** Paste a passage into **Text translation**, or create a project and import a TXT or Markdown file. You can skip the tour and resume it from Home.
2. **Choose how to translate.** Write a draft by hand or add a connection under Services. Review the public sample before sending a trial. An online service receives the content you send and may charge for it. Check the endpoint and settings before using sensitive files.
3. **Review and export.** Edit a passage in the project document and save it. Choose **Export current translation** for the draft or **Accepted translation** in the review tools. An export uses a snapshot of the work at submission. Later edits appear in your next export.

[Workbench](docs/plan/0.1.0/workbench-guide.md) · [Services and settings](docs/plan/0.1.0/settings-guide.md) · [Prompt library](docs/plan/0.1.0/prompt-library-guide.md)

### Optional PDF and source plugins

**Start with TXT or Markdown.** PDF import and PDF export require a compatible plugin. The planned `0.1.1` installers and portable ZIP contain no PDF engine. Open **Plugins** and search by name or purpose, or filter by category and installation status. On Windows x64, select **MinerU**, review its terms and download size, then confirm installation. The adapter comes from the project's GitHub Release; pinned Python, dependencies and models download from Python.org, PyPI and Hugging Face. The third-party files total 615,244,764 bytes.

With MinerU 4.5.8, use **Basic** (the default) for tables, formulas and scans. For a quick text preview, choose **Flash** when importing the PDF. Both modes run locally and use the same download. Switching modes leaves existing documents and revisions intact.

To update a managed copy, open **Plugins → MinerU → Update plugin**. If a saved translation needs its original engine, choose **Use previous version** and restart. This uses the last distinct local installation without downloading the models again. Keep a backup before removing the plugin or switching to a third version.

If prompted, install or repair the [Microsoft Visual C++ Redistributable (x64)](https://aka.ms/vc14/vc_redist.x64.exe) and retry the plugin installation. Windows may ask for administrator approval.

Save your work, quit ivoraige completely and reopen it after installation. Check for **Ready** before importing a PDF. A trusted local MinerU adapter `.tar.gz` is also accepted, but still needs the third-party runtime download. The separately versioned `ivoraige-mineru-adapter-0.1.0.tar.gz` is planned as a `v0.1.1` Release attachment. BabelDOC is not an official first-release download; existing trusted local packages remain an option. Keep the original PDF, data and matching plugin runtime for future exports.

[PDF guide](docs/plan/0.1.0/pdf-guide.md) · [Independent source plugins](docs/plan/0.1.0/installation-guide.md#offline-independent-source-plugins)

## What works today

- **One workspace.** The CLI, browser, desktop and [MCP](docs/plan/0.1.0/mcp-guide.md) can use the same data directory. Browser and HTTP clients need pairing. Keep pairing links private. Quitting the tray and stopping the background service are separate actions. See [entry and background controls](docs/plan/0.1.x/host-control-guide.md).
- **Projects and exports.** Work with project documents, terminology, resumable tasks and saved revisions. Export drafts or accepted translations to Markdown and JSON. If a PDF engine is missing, you can still view previously saved exports.
- **Local data.** Before upgrading or moving your files, save open drafts, stop the service using the database and back up the database, settings and managed originals together. Rolling back the application leaves your data at its existing version.

See [capabilities and limitations](docs/plan/0.1.0/capabilities.md) for details. Most linked guides are in Simplified Chinese.

## Where we are heading

The first release focuses on installing, using and maintaining the Windows application, including optional MinerU on Windows x64. Work on BabelDOC distribution and other platforms will continue after launch. The [0.1.x roadmap](docs/plan/0.1.x/rollout.md) covers Cordis and DSH integration, independently selectable entries, additional formats and integrations with other tools.

## Explore and contribute

[Open an issue](https://github.com/KongouAirlines/ivoraige/issues) with what you tried and what happened. Share only original or authorized examples. Remove private text and credentials. See [contributing](CONTRIBUTING.md) for DCO sign-off and [security reporting](SECURITY.md) for private disclosures.

The core uses **LGPL-3.0-or-later**. The business modules listed in [LICENSE](LICENSE) use **MIT**. The optional BabelDOC Python plugin source uses **AGPL-3.0-only**. See [third-party acknowledgements](THIRD_PARTY.md).
