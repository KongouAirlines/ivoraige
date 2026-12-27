# Contributing to ivoraige

Check the [capability map](docs/plan/0.1.0/capabilities.md), existing issues and
[follow-ups](docs/plan/follow-ups/README.md) before starting. Discuss large changes
first; keep each pull request focused.

## Issues and pull requests

For bugs, include the version or commit, platform, expected and observed behavior,
and steps to reproduce. Use small original or authorized samples, without private
documents or credentials. Report vulnerabilities through [SECURITY.md](SECURITY.md).

Use Node.js **26.15.1** (`.node-version`) with npm by default. Node 24 is compatibility-only; the runtime range remains `>=24.24.0 <25 || >=26.15.1 <27`. Later stable
patches within either supported major are suitable for source work; Node 25
and future majors are outside the current supported range:

```sh
npm ci
npm run setup:dsh
npm test
npm run smoke:package
```

### Continuous integration

Ready PRs and pushes to `main` use the [changed files](scripts/ci-scope.mjs) to select platforms and checks. Opening a draft does not start builds. Marking it ready tests the latest merge candidate. A planning-only change can run without installing dependencies. Use `node scripts/check-planning-docs.mjs --all` to check the planning set locally.

Full runs use the locked dependency set on Node.js 26.15.1 across Linux, Windows and macOS. They run on the merge queue, release branches, version tags and manual dispatch. To check a branch in full, select **Actions → Kernel distribution smoke → Run workflow**. The `interact` option needs an interactive Windows desktop. Manual and release runs retain the Windows preview binaries for three days. Node 24 remains supported without a CI job.

See the [development guide](docs/plan/0.1.0/development-guide.md) and, for PDF work,
[PDF development](docs/plan/0.1.0/pdf-development.md). Default tests use a mock
provider. Run checks relevant to your change and state what you ran; documentation
edits do not need the full suite. Keep business behavior in its owning service or
adapter. Update both READMEs and the relevant guide when behavior or setup changes.

## UI contributions

Web, desktop and plugin views share the [UI specification](docs/requirements/0.1.x/ui-style.md). Reuse the theme variables and controls, localize interface text and keep document languages independent. After setup, run `npm run check:ui` and tests for the affected interaction. Include representative screen states and limitations in the PR. The same style tests run in the normal test suite and CI. Record a design change in the specification and its tests together.

## License and sign-off

The core uses **LGPL-3.0-or-later**, the existing business modules listed in
[LICENSE](LICENSE) use **MIT**, and the separate BabelDOC Python plugin uses
**AGPL-3.0-only**. Independent plugins declare their own license; third-party
notices remain intact. Contributions use the license of the component changed.

Sign off every new contribution commit under the
[Developer Certificate of Origin 1.1](https://developercertificate.org/), certifying
your right to submit it under that license:

```sh
git commit -s
```

This adds `Signed-off-by: Your Name <you@example.org>` to the commit message.
Use your own identity and sign off only contributions you can certify. The sign-off
becomes part of public Git history; it is distinct from a cryptographic commit signature.

Plugin delivery tests use pnpm 11.29.1 from the locked development dependencies installed by `npm ci`; no global pnpm is required. The installer launches that package through the current Node executable on every platform. Published source-package consumers install pnpm separately.
