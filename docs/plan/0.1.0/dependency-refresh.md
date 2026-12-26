# Dependency refresh and latest-Node CI (2026-11-08)

Software remains `0.1.0`. This change starts at `main/9a7c930` on `codex/0.1.0-dependency-refresh` and updates the existing runtime dependency closure without changing application protocols, data schemas or the DSH integration.

## Versions and scope

| Package | Previous | Updated |
| --- | --- | --- |
| `zod` | 4.4.3 | 4.6.7 |
| `fast-uri` (AJV dependency) | 3.1.8 | 3.1.9 |
| `@modelcontextprotocol/server`, `client`, `core` | 2.3.1 | 2.4.0 |
| `@modelcontextprotocol/node` | 2.1.1 | 2.1.2 |
| `@hono/node-server` | 1.19.17 | 2.1.6 |
| `hono` | 4.13.13 | 4.13.17 |
| `yaml` | 2.9.0 | 2.9.1 |
| `semver` | 7.8.5 | 7.8.6 |
| `marked` (development only) | 18.1.1 | 18.1.3 |

Direct dependencies remain exact pins. Transitive packages are fixed by the lockfile. MCP node 2.1.2 explicitly accepts `@hono/node-server` `^1.19.9 || ^2.1.3` and requires server `^2.4.0`; no override bypasses upstream compatibility ranges. The server, client and core resolve to one matching 2.4.0 family.

DSH stays at `639ed015397290b3745d163aafe02ffee4aa3f84`, with its matching vendored Cordis, Cosmokit and Schemastery. `@earendil-works/pi-ai` remains 0.87.1. React, React DOM, jsdom, chokidar and BabelDOC are unchanged. The MCP wire mapping, storage formats, export behavior and engine compatibility policy are unchanged.

## CI and runtime policy

The [official Node release index](https://nodejs.org/dist/index.json) identified [26.13.0](https://nodejs.org/en/blog/release/v26.13.0) as the latest stable release on this date; 27.0.0-alpha.0.0.0 is a prerelease. The package workflow now runs the locked dependencies on exactly Node 26.13.0 across Linux, macOS and Windows, retaining both Python fixture stages, the full Node suite and the isolated package smoke. The previous Node 24 jobs and additional Windows 26.12.1 job are removed from the matrix. Issue triage keeps its existing permission and sandbox boundaries; its upstream action runtime limitations are documented below.

Node 26.13.0 is the default development version (`.node-version`), the DSH build targets `node26`, and Windows portable builds pin the official 26.13.0 executable and matching license. Node 24 is compatibility-only: `engines` and the runtime gate remain `>=24.22.1 <25 || >=26.12.1 <27`, without a Node 24 CI job. Historical Node 24 and 26.12.1 evidence remains historical. Portable build and smoke compare the executable SHA-256 with the official manifest (`14319838b3f355e0398c13569a90270bce4fc68f25189f58c59b03dadae0e6d5`); build evidence records that digest and its upstream URL. No release is published.

The local verification used the official isolated `node-v26.13.0-win-x64.zip`, SHA-256 `dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a`, matching the [official SHA-256 manifest](https://nodejs.org/dist/v26.13.0/SHASUMS256.txt). The system Node installation was not changed.

## Observed verification

Windows x64, Node 26.13.0, bundled npm 11.20.0 and Python 3.13.12:

- Every changed package's tarball URL and integrity were checked against `registry.npmjs.org`; the lockfile uses official registry URLs. A clean `npm ci --ignore-scripts` passed. The initial restricted-shell clean install failed with EPERM before the successful retry in the subprocess/loopback-capable execution environment.
- Official-registry `npm audit` reported **0 advisories** across the final lockfile. The machine's default npm mirror does not implement the audit endpoint, so its failed request is not audit evidence.
- `npm test` rebuilt Node and browser bundles, then passed **558 tests, 3 skipped, 0 failed** (561 total). The Windows skips are two file-symlink fixtures blocked by EPERM and a POSIX-permission fixture, not accepted coverage for those paths.
- Focused dependency-closure and MCP transport/lifecycle tests passed **24/24**. This covers the official 2.4.0 client with stdio and Streamable HTTP, cancellation and shutdown behavior.
- Python sidecar protocol/engine-boundary fixtures passed **20/20**; release archive audit fixtures passed **4/4**. They do not exercise a real BabelDOC engine or PDF quality.
- The generated DSH bundle lists **1,020 source inputs**. Its actual dependency inputs and matching license notices include zod 4.6.7, fast-uri 3.1.9, yaml 2.9.1 and semver 7.8.6; pi-ai remains 0.87.1. New regression tests check patched schema/URI versions in the lockfile, installed packages and actual bundle inputs, and matching MCP server/client/core versions.

`npm run smoke:package` passed with an **83-file** tarball: isolated parsing, same-version reinstall with complete data backup, saved settings, frozen snapshot and original exports, MCP discovery/call and static UI. Remote exact-head CI is checked separately in the pull request. No paid model, real credentials, private document corpus or user-library migration was used. Follow-up IDs were not added, advanced or resolved.

## Third-party Actions boundary

GitHub currently accepts only `node20` and `node24` for [JavaScript action runtimes](https://docs.github.com/en/actions/reference/workflows-and-actions/metadata-syntax#runsusing-for-javascript-actions). A project `setup-node` step controls shell commands, not an action's `runs.using` runtime. The pinned [checkout action](https://github.com/actions/checkout/blob/11d5960a326750d5838078e36cf38b85af677262/action.yml) uses Node 20 and [github-script](https://github.com/actions/github-script/blob/ed597411d8f924073f98dfc5c65a23a2325f34cd/action.yml) uses Node 24. The pinned [Codex composite action](https://github.com/openai/codex-action/blob/1d82a3dba7c7988ec71ecae1ed5b8e8db96495c5/action.yml) also invokes `setup-node` with Node 24 internally and has no Node-version input; upstream main still has that restriction at this check. No fork, unsupported runtime override or local replacement is introduced. These third-party runtimes are not evidence that project builds or portable artifacts run Node 24.

## Node 26 default and compatibility verification

The follow-up uses the same official isolated 26.13.0 ZIP above and the official Node 24.22.1 Windows x64 ZIP (SHA-256 `d2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5`, checked against its [release manifest](https://nodejs.org/dist/v24.22.1/SHASUMS256.txt)). The system Node installation is unchanged.

- Node 26.13.0 rebuilt the application and passed **559 tests, 3 skipped, 0 failed** (562 total).
- The actual Node 24.22.1 executable parsed and ran that same `node26` bundle, then passed **559 tests, 3 skipped, 0 failed**. This includes native explicit-resource-management syntax emitted by the newer build target; compatibility is observed at the supported 24.22.1 floor, not inferred from the engines declaration.
- Both suites use a subprocess/loopback-capable shell. Initial restricted-shell attempts failed Windows sidecar process-tree cleanup; those failed attempts are not counted as passing runs. The three final Windows skips remain file-symlink/POSIX-permission limitations.
- Python sidecar fixtures passed **20/20** and release-archive fixtures **4/4**.
- A fresh Windows portable ZIP was built with the exact official 26.13.0 executable. Artifact-isolation smoke passed all seven checks: text-only capabilities, static UI, instance reuse, import/accept/export, same-version program-directory replacement, restart/frozen replay and zero model calls. The packaged Node executable matches the official SHA-256 and its license matches the official ZIP. This is a development-machine isolation check, not Windows Sandbox, PDF component or clean-tag release acceptance.
- `npm run smoke:package` passed with the **83-file** tarball under both Node 26.13.0 and Node 24.22.1, including same-version reinstall/data backup, persistence, frozen/source exports, MCP and static UI.

## 2026-12-26 release security refresh

The npm lock now uses tar 8.2.1, undici 7.30.1, ws 8.23.4, cross-spawn 7.1.2, parse5 8.1.1, and hono 4.13.28. The first five address the affected ranges in [tar](https://github.com/advisories/GHSA-7c32-79xj-j3jp), [undici](https://github.com/advisories/GHSA-xjj6-f33q-929c), [ws](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), [cross-spawn](https://github.com/advisories/GHSA-w3gc-668g-rf8f), and the parse5 advisory returned for 8.0.1. Hono was refreshed within the existing parent range; the reported Lambda-only issue was not established as an application exploit. All seven updated npm package integrities (including parse5's entities dependency) matched official registry metadata. `npm audit --package-lock-only --registry=https://registry.npmjs.org --json` returned zero advisories for this lock snapshot, not for all native binaries or future installs. No DSH upgrade or production dependency reclassification was made.

Tar 8 returns a response-like entry rather than an EventEmitter. The npm release verifier now awaits the entry body within `onEntry`, after the same path/type/size validation, and continues comparing exact bytes. Existing install/extract/list paths retain their verification. The dependency-closure test checks the patched locked and installed npm versions without requiring build-only packages to be part of the DSH bundle.

Desktop `serde_json` is locked to 1.0.157 for [RUSTSEC-2026-0649](https://rustsec.org/advisories/RUSTSEC-2026-0649.html), [0650](https://rustsec.org/advisories/RUSTSEC-2026-0650.html), and [0659](https://rustsec.org/advisories/RUSTSEC-2026-0659.html); the installer already used that version. Crates.io index checksum, non-dev dependencies and feature lists were compared; only an upstream test-only dependency changed, so the desktop package version/checksum were updated without altering its resolved feature closure. Cargo was unavailable on the local Windows executor; locked desktop and installer builds remain required on CI. The OSV follow-up found the desktop's Linux GTK `glib` 0.18.5 iterator unsoundness (fixed in 0.20.0, [RUSTSEC-2024-0429](https://rustsec.org/advisories/RUSTSEC-2024-0429.html)); it cannot be resolved with a lock-only update across the fixed Tauri/Wry GTK major-version boundary. This is a separate Linux desktop release risk. Other queried Rust hits were unmaintained notices, not demonstrated application vulnerabilities. Optional Python engines/sidecars (including pypdf) are separate release closures and were not updated here.

On Windows, Node 26.12.1, `npm ci --ignore-scripts`, the pinned DSH build and the Web build succeeded. Narrow dependency-closure, components, install plan and release-docs regression passed 36/36, including normal verification against the staged npm bytes, archive rejection cases, local component installation and bad digest/traversal handling. A wider run reached 56 passes, 31 failures and one skip before the tar reader adaptation: the Node event API regression was reproduced separately and fixed; other host-dependent failures were blocked by the Windows native ACL boundary even with the freshly built same-source native module (win32 5, owner-permissions-unverified). No host ACL relaxation was introduced. Full host, update and package-smoke coverage remains to be run on a suitable Windows runner; macOS/Linux CI, Rust builds and final distribution acceptance remain separate.

### December 2026 Node runtime security update

The December 9 [Node security releases](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases) fixed affected Node 24 and 26 release lines; the December 17 [V8 JSON.parse security update](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability) additionally affects Node 26. The minimum supported versions are now 24.24.0 and 26.15.1, respectively. The default development, CI and bundled Windows executable are pinned to 26.15.1. Node 24 remains compatibility-only. The old status-check context name is retained until branch protection can be confirmed; its actual setup-node pin is now 26.15.1.

Downloaded the Windows x64 26.15.1 and 24.24.0 archives and the 26.15.1 native SDK headers/import library from the official Node distribution and verified SHA-256 against the upstream manifests. Verified actual Node 26.15.1 executable SHA-256 b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e; copied its matching LICENSE. The official 26.15.1 SDK headers SHA-256 is 3f60c4c9207036010691b8506556dca58b8e7857958bdf0cb09e408692d206d2; the node.lib SHA-256 is unchanged. Node 26.15.1: 39 focused dependency/runtime/component/install/release-document tests passed. Node 24.24.0: all 3 runtime tests passed. Both binaries ran the CLI help entry successfully. No global runtime changed. Actual final package builds and host lifecycle tests remain for the integrated release on CI and a real Windows runner. No release was published.

### Review follow-up: dependency security floors

The first lock snapshot above predates the follow-up to the Undici cache/redirect advisory. [GHSA-v75p-g438-v7rr](https://github.com/nodejs/undici/security/advisories/GHSA-v75p-g438-v7rr) covers the 7.30.1–7.30.3 patch line when shared cache and redirect interceptors are combined; application reachability was not established. The direct pin and lock now use 7.30.4, whose tarball and integrity match the official npm registry. The regression test requires the reviewed tar 8.2.1, ws 8.23.4, Hono 4.13.28 and Undici 7.30.4 baselines and rejects affected versions using the same assertion as the installed/locked closure test. Existing cross-spawn, parse5, zod and fast-uri floors remain at their patched baselines. This is a release-build regression test, not an additional runtime check or a claim of universal vulnerability coverage.

Official-registry lock-only npm audit reported 0 advisories. A clean `npm ci --ignore-scripts` succeeded on the existing development Node 26.12.1 (which warns because it is below the new runtime floor); the isolated official Node 26.15.1 then rebuilt DSH from 1,962 inputs and passed all three dependency-closure tests. The generated license inventory contains `undici 7.30.4 (MIT)`. The separate production dependency closure and final release verification remain with their respective release stages.
### Production dependency boundary before first release

The source build still installs its full locked dependency set. The packaged DSH bridge and Web SPA already contain the code they use from pi-ai, regexpp, Standard Schema, chokidar, execa, js-yaml, React, ReactDOM and resolve.exports. esbuild only runs while building. These ten direct dependencies are development-only after the reclassification; their versions, registry locations and integrities are unchanged. Bundled source and the generated license notices are still shipped. AJV stays a production dependency because dynamically generated validators can reference its runtime helpers; the directly imported MCP, semver, tar, undici, yaml and zod packages also stay.

Windows x64, official Node 26.15.1, npm 11.21.3: independently ran npm ci --omit=dev --ignore-scripts against the preceding and candidate lockfiles. Resolved production lock locations fell from 158 to 15 (including cross-platform variants); actual installed packages fell from 133 to 15. Summed installed file lengths fell from 101,711,838 to 22,168,464 bytes (78.2% reduction). The candidate was installed after the baseline in the same throwaway npm cache; one observed elapsed time was 10.24s versus 2.67s, not a controlled timing benchmark. Rebuilt both the pinned DSH bridge and Web assets. Packed and installed the actual npm artifact into a separate consumer directory outside the source checkout; the CLI help entry worked. The candidate tarball was 3,009,926 bytes compressed, 10,419,063 unpacked, before subsequent documentation changes.

The installed production package ran a mock localhost OpenAI-compatible model stream inside a real DSH background job, with one model request, tested settings rejection of an invalid maxTokens value, and served production HTML/JS/CSS plus MCP initialization successfully. The provider catalog also loaded without a separate pi-ai package. This is an isolated no-store probe, not proof of every provider's live authentication or host-owner lifecycle. Full persisted-task, native installation and owner-authentication checks remain in the existing package/distribution smoke on a real runner. No production ACL changes or user credential access.

The existing npm package smoke now invokes this probe once against its actual production npm install; the integrated probe completed in 1.29s on this Windows run. The installed npm launcher checks passed. The next existing persistent-store package step was blocked by Windows ACL validation (owner-permissions-unverified, win32 5); the Windows portable build reached its production-only staged runtime boot probe and hit the same host ACL limitation before final ZIP completion. Dependency/component/install-plan/runtime tests passed 32/32. These are partial packaging results, not successful full distribution acceptance.

After rebasing on the reviewed Undici 7.30.4 security update, regenerated the lock with official Node 26.15.1/npm 11.21.3 and compared it with the new base: no package version, integrity or resolved URL changed, and the production lock locations remain 15. Clean development install, pinned DSH/Web rebuild, and all 33 dependency/component/install-plan/runtime tests passed. Independent locked production install contained 15 packages, 22,213,543 bytes, including Undici 7.30.4. Repacked and installed the actual candidate into a fresh external consumer directory; the full production runtime probe and CLI help passed again. The tarball was 3,009,965 bytes compressed and 10,418,751 unpacked before this evidence note. Did not rerun the already characterized ACL-blocked full local host lifecycle.
