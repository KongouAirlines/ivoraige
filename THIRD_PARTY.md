# Third-party runtime sources

The `0.1.1` source tree uses the pinned source bridge, dependency lock
and build license handling described below. The CLI and WebUI share the current
kernel. The retired MVP service remains on `codex/archive-mvp-0.0.0`
(commit `27eec14`); `0.1.0-dev.0` identifies historical Windows/PDF artifacts,
not the current source package version.

The workbench bundles the original Inter 4.1 variable and IBM Plex Mono 2.5.0 regular
fonts in WOFF2 format. Their SIL Open Font License 1.1 texts and copyright notices
ship in `dist/web/assets/fonts/` and the WebUI's `THIRD_PARTY_LICENSES.txt`.
[Source copies and notices](web/assets/fonts/) · [Inter upstream](https://github.com/rsms/inter/blob/v4.1/docs/font-files/InterVariable.woff2) · [IBM Plex Mono upstream](https://github.com/IBM/plex/blob/ba3013d72a8419a22c758cc51c44e04ac7ea565b/packages/plex-mono/fonts/complete/woff2/IBMPlexMono-Regular.woff2)

The optional PDF sidecar is separate from the Node bundle. Its pinned Python
runtime installs the derived BabelDOC 0.7.1+ivoraige.3 and PyMuPDF 1.26.7 from
`sidecars/babeldoc/requirements.lock`. The main npm package excludes the Python
plugin, its setup script, Python environments, wheels, model weights and
downloaded assets. Plugin source remains in the repository and is included
in the separate PDF component with its own AGPL notice. The upstream BabelDOC 0.7.1 metadata declares
`AGPL-3.0`; PyMuPDF 1.26.7 declares dual `GNU AFFERO GPL 3.0 or Artifex
Commercial License`. Before redistributing a bundled sidecar or Python
dependencies, review the upstream license texts, notices and distribution
obligations. The separate Windows x64 BabelDOC test bundle combines the
self-contained Cordis adapter, a PyInstaller 6.22.3 runtime and an asset archive.
Runtime metadata and license files accompany the engine. Asset provenance and
notices are in `sidecars/babeldoc/asset-licenses/`. The base application does
not install the engine or the model assets. Binary redistribution still depends
on the [distribution review](docs/plan/0.1.x/pdf-distribution-closure.md).

The derived source bridge and exact official base revision are recorded in
[its patch notice](sidecars/babeldoc/patches/0.7.1/README.md). Rust parser limits
are unchanged. The wheel includes a Cargo CycloneDX SBOM in addition to its
AGPL license; that inventory is not a complete set of native dependency license
texts. New binaries require a separate native-license and platform audit. The
Linux development wheel uses glibc 2.34, not the official wheel's 2.28 baseline.

The optional `plugins/mineru/` package contains ivoraige's MIT-licensed
JavaScript and Python adapter, setup scripts, locked download list and notices.
It does **not** bundle MinerU, DocVortex,
Python wheels, model weights, fonts, native libraries or downloaded assets.
The bridge uses the local MinerU **4.5.8** SDK. It selects local models,
enables offline mode and blocks common Python socket connections during parsing. [MinerU's 4.5.8 license](https://github.com/opendatalab/MinerU/blob/mineru-4.5.8-released/LICENSE.md)
is Apache 2.0 with additional commercial-threshold and online-service
attribution terms, published as `LicenseRef-MinerU-Open-Source-License` in its
[package metadata](https://github.com/opendatalab/MinerU/blob/mineru-4.5.8-released/pyproject.toml).
After confirmation, the Windows x64 plugin manager downloads runtime files directly
from Python.org, PyPI and Hugging Face. Review the [adapter notices](https://github.com/KongouAirlines/ivoraige/blob/v0.1.1/plugins/mineru/NOTICES.md)
and model terms for your use. This release does not redistribute those
third-party files. The adapter uses the host's DSH runtime.

The earlier GitHub Releases and their assets were withdrawn on 2026-10-19. The historical audit of the
`v0.1.0-dev.0` Windows/PDF release found gaps in
applicable notices, embedded dependency provenance and corresponding-source
materials. Included metadata and license files do not establish complete
coverage. See the [release archive audit](docs/plan/0.1.0/pdf-license-audit.md)
for the exact artifacts and F-B conditions to revisit before distributing new
binaries. Withdrawal does not repair the old archives, and the Node bundle
notice fix described below does not establish coverage for a complete distribution.

The Windows portable base build is pinned to Node.js 26.15.1 and its upstream license
(`scripts/NODE-LICENSE-v26.15.1.txt`), production npm dependencies and generated
DSH/WebUI notices. The component installer uses `tar` 8.2.1 under the Blue Oak Model License 1.0.0 (BlueOak-1.0.0); its
package and transitive notices remain in the production dependency tree. The
lockfile also pins `undici` 7.30.4 and `eventsource-parser` 3.1.1. Both MIT
notices remain in the installed dependencies. Build scripts and pinned lockfiles are included in the source repository;
private release recipients must retain access to that corresponding source.

The Windows desktop component carries `app/dist/native/DESKTOP-NOTICES.txt`.
It includes the Rust package versions and notices, a link to the
[selectors source](https://github.com/servo/stylo/tree/572ecba2d1600e7c3d490586692a209faf703baa/selectors),
and the license and notices for the statically linked WebView2 loader from
[Microsoft.Web.WebView2 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47).
The loader is part of the desktop build even when the installer leaves out the
optional Evergreen Runtime installer. The latter has separate Microsoft terms.

Windows Setup includes `maintenance/SETUP-NOTICES.txt`. The tray settings
helper includes `app/dist/tray/SETTINGS-NOTICES.txt`. For a desktop install
with the Evergreen installer included, the terms are also available in
`maintenance/WebView2-Terms.txt`. Microsoft Defender SmartScreen is enabled
by default in WebView2 and collects and sends information to Microsoft.
See [SmartScreen](https://learn.microsoft.com/en-us/microsoft-edge/privacy-whitepaper#smartscreen)
and the [Microsoft Privacy Statement](https://aka.ms/privacy).

The 0.1.1 Windows installers, portable ZIP and npm package exclude the
separate BabelDOC and MinerU adapter packages, Python sidecars, engines,
and models. Users may install the separate MinerU adapter from the release
or select a trusted local package.

The Windows portable ZIP and the installer's CLI component include
[pnpm 11.29.1](https://www.npmjs.com/package/pnpm/v/11.29.1) for offline
installation and removal of local plugins. The npm package of ivoraige
excludes this tool. The Windows build copies six files unchanged from the
package pinned in `package-lock.json` to `app/node_modules/pnpm/`:
`package.json`, `LICENSE`, `bin/pnpm.mjs`, `dist/pnpm.mjs`, `dist/pnpmrc`
and `dist/worker.js`. Both JavaScript bundles retain their upstream notices.

[Additional notices](scripts/licenses/0.1.0/pnpm-11.29.1.txt) ship beside
pnpm's MIT license as `THIRD_PARTY_NOTICES.txt`. They include links to the source
and rebuild instructions for OpenPGP.js 6.3.3 (LGPL v3 or later), the
source for next-path (MPL 2.0) and the native credits for Yarn's libzip.
The application directory contains `COPYING` and `COPYING.LESSER`.

When updating the tool, inventory the package names and versions in the
source-path comments of both bundles against the upstream
[lockfile](https://github.com/pnpm/pnpm/blob/ad7b6d05b7444c5ecc4044be0bd7c2c385911709/pnpm-lock.yaml).
For 11.29.1 these identify 417 external package versions. The Node source
map inside the OpenPGP.js package identifies eight more. Inspect Yarn's
three Brotli-compressed scripts separately. The Plug'n'Play hook and ZIP
worker account for another eight package versions, including an older tar
inside the worker. These embedded versions do not appear in ivoraige's
production lockfile audit. Match the npm
archives to their lockfile integrity values, collect the license and
notice files (including nested notices), and check the upstream projects
and README files where text is missing. Check embedded native modules
separately. Keep the supplemental file named for the exact pnpm version.

The current records service mounts the same pinned DSH storage hub,
storage-domain and storage-sqlite plugins. SQLite comes from Node's built-in
`node:sqlite`; business code never accesses that backend directly. The npm
tarball includes the generated DSH bundle, WebUI assets and license notices.
Build-only dependencies, including React, ReactDOM and pi-ai, remain pinned for
source builds; bundled dependencies retain their generated notices even when
their standalone npm packages are no longer installed in production.

The translation stage also mounts the pinned `dsh-llm`, `dsh-llm-pi-ai`,
`dsh-credentials-local`, and `dsh-jobs-local` plugins. The business layer in
`src/translation-model.mjs` assembles translation requests; `src/tasks.mjs`
adds the durable document queue and checkpoints. It does not implement a
provider HTTP client or a second credentials backend. Credentials use DSH's
named environment references or its managed YAML file. The text workbench
boots a DSH profile with `dsh-settings` and `dsh-config-editor`; model routes
and selection persist there and can update live. The React WebUI and CLI
forward to the same kernel operations as HTTP. Export consumes frozen
revisions and does not call the LLM.

The current build uses Cordis, LLM runtime, pi-ai adapter, profile/settings and storage modules from
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) at commit
`639ed015397290b3745d163aafe02ffee4aa3f84`. The DSH source is MIT licensed,
Copyright (c) 2026 DeepSeek. Its vendored Cordis, cosmokit and schemastery
copies retain their upstream MIT license and attribution files; the build uses
these matching vendored copies, rather than separately updating Cordis.

The source checkout and generated bundle are local, ignored artifacts. Obtain
the fixed checkout with `npm run setup:dsh`; an existing clean checkout at the
fixed commit is reused. Run `npm ci` in a clean project, then `npm run build`.
The current build requires dependencies in the repository-root `node_modules`;
historical experiment dependency directories are not a supported substitute.

The build backports four OpenAI chat model entries into the bundled pi-ai catalog. Their capacity defaults, reasoning support and pricing come from the [pinned upstream catalog](https://github.com/earendil-works/pi/blob/e6282244219b72d79cc7ece74463a68d982d868c/packages/ai/catalog/families/openai.ts).

The dependency lockfile fixes `@earendil-works/pi-ai` 0.87.1,
`@standard-schema/spec` 1.1.0, `@eslint-community/regexpp` 4.12.2,
`ajv` 8.20.0, `chokidar` 4.0.3, `esbuild` 0.28.2, `js-yaml` 4.3.2,
`resolve.exports` 2.0.3, `semver` 7.8.6, `yaml` 2.9.1, `zod` 4.6.7,
`react` 18.3.1 and `react-dom` 18.3.1, plus their transitive dependencies.
These dependencies come from the pinned DSH source used in the build closure:
`credentials-local` imports `yaml` and `chokidar`; `config-editor` imports both
`js-yaml` and `yaml` (the latter preserves YAML structure and comments);
`app-boot` also imports `js-yaml`. Its compatibility modules import `semver`,
the config-schema projector loads `ajv`, its pattern validator loads
`@eslint-community/regexpp`, and profile resolution imports
`resolve.exports`. React and React DOM power the browser workbench. The
earlier dependency audit reported zero advisories at the time of that audit;
this is historical evidence, not a current security assurance.

esbuild bundles the reachable Node runtime into `dist/dsh.mjs` and the browser
runtime into `dist/web/app.js`. The Node output includes `DSH-LICENSE.txt`,
`THIRD_PARTY_LICENSES.txt` with actual bundled package notices, and
`build-evidence.json` listing its source inputs. The WebUI output includes
`dist/web/THIRD_PARTY_LICENSES.txt` for React, React DOM and scheduler. Keep
these notices with any distributed bundle. The DSH bundle preserves attribution
headers; the build embeds the pinned LLM package version so its attribution
does not read the project's manifest or depend on the original checkout path.

Three bundled npm packages do not publish a standalone license file in their
installed package root. The notice builder takes `data-uri-to-buffer@4.0.1`'s
MIT text and Nathan Rajlich copyright from that package's `README.md`. It uses
the [MIT license at the pinned pi source commit](https://github.com/earendil-works/pi/blob/f07218c4d4bbc12bef056a7058c3dd49dfe41abe/LICENSE)
for `@earendil-works/pi-ai@0.87.1`, and the
[JavaScript libraries MIT license at the pinned Standard Webhooks commit](https://github.com/standard-webhooks/standard-webhooks/blob/b4d2c14fc5b4ccff3ff271e3b087dff812254c59/libraries/LICENSE)
for `standardwebhooks@1.1.1`. Exact copies of the latter two texts are kept in
`scripts/licenses/0.1.0/`; the builder accepts these fallbacks only for those
versions and fails if another bundled dependency lacks a notice. This closes
empty sections in the new Node bundle; it does not change previously uploaded
Windows or PDF archives.

The current translation service in `src/translation-model.mjs` uses DSH LLM
routes. Credential values are resolved by DSH at runtime; setup and build do
not read model credentials. The current workbench persists a named credential
reference and DSH model settings, while explicit translation configuration
remains available for examples and tests. When a provider omits usage, the
business task records unknown (`null`) rather than zero.

The MCP entry uses the official `@modelcontextprotocol/server` 2.4.0 and
`@modelcontextprotocol/node` 2.1.2 packages (Apache-2.0), kept as production
npm dependencies with their license files. The official client 2.4.0 is a
development-only dependency for protocol and package acceptance tests.

The lockfile also fixes `fast-uri` 3.1.9 in the AJV closure and
`@hono/node-server` 2.1.6 / `hono` 4.13.17 for the MCP Node transport. Their
upstream license files remain in the installed packages; bundled notices follow
actual build inputs.
