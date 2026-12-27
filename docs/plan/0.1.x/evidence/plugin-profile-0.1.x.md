# P05 profile installation and recovery evidence

The observations below describe the development builds used in the original tests. For the supported toolchain and current checks see [plugin delivery development](../plugin-delivery-development.md) and the [Windows package exercise](windows-plugin-delivery.md).

## Local observed result

On Node 24.22.1, the stable implementation passed the full `npm test`: 587 tests,
585 passed, 2 skipped, 0 failed. Package smoke also passed, including isolated
core install and separate MinerU source-package install/disable/remove. An earlier
run made during a validation-lease edit failed four installation probes because
already-loaded installer code did not release the newly added child lease; three
existing PDF tests also hit their unchanged short sidecar handshake deadlines
under concurrent local runs. The stable rerun above passed those same tests without
loosening the protocol deadlines. This evidence is compatibility-line only.

The final source-package baseline also includes renderer fix `b56db0d22bdabfb0adb3afd19c8b77479013868d`; its parent is the original `c76cfe0` delivery input.

## Review hardening

All pnpm invocations, including upstream's post-install compatibility repair,
receive the same offline, ignore-scripts, no-auto-peers, local-store and copy
options through the native operation's shared argument prefix. A pure local stub
forces post-install rejection and checks both argv sets without network access or
package scripts. Real package-manager smoke uses pnpm 11.25.0; the three-platform
CI setup explicitly installs this version rather than assuming a global pnpm.

Profiles are canonicalized before source-overlap checks and all subsequent
operations. Every nested bundle row requires an explicit unique ID and module
name, and every declared row must be present and ACTIVE in the isolated probe.
This controlled delivery slice does not accept dormant/disabled child rows inside
an enabled bundle: disable the whole bundle through the management entry instead.
Native AppBoot diagnostics alone skip disabled or missing rows and therefore are
not sufficient installation evidence.

Cancellation may reject a child-process promise before the child exits. If a
validator still holds its probe lease, the installer retains the transaction,
reports CONFLICT with recoveryPending and validationPid, and performs no package
restore. All normal profile entries remain locked out until that process exits.
The regression uses a real locally installed test plugin which ignores SIGTERM,
waits at an explicit activation barrier, and proves that recovery happens only
after SIGKILL releases the probe lease. Native package-run recovery uses the
upstream recorded-process gate independently.

## CLI path-alias correction

PR #97's macOS job `128990495675` at `b5cbdda966b36dcb29135f38e1ae8ee894ec978d`
passed the full suite but failed package smoke: the plugin CLI exited successfully
with empty stdout, so the smoke's JSON parse failed. Its entry guard compared the
canonical module URL with an unresolved argv path. macOS temporary-directory
aliases and npm executable links can therefore skip dispatch entirely.

A real directory-symlink invocation reproduced exit 0 with empty stdout on Linux.
Commit `867179b8f8ddaa278df0493f790fcbe531698b53` applies the existing CLI's
`realpathSync` comparison to both paths. The regression checks direct and aliased
execution as well as importing the module without dispatch. On Linux/Node
24.22.1, the focused regression and offline package smoke passed; the full suite
reported 596 tests, 594 passed, 2 skipped and 0 failed. Post-fix Node 26/macOS CI
has not yet established the result on that platform.

The cancellation regression also distinguishes platform signal behavior: its
POSIX validator ignores SIGTERM and must retain the recovery journal, whereas
Windows may terminate it and permit immediate rollback. Both paths verify final
ownership release and restoration. Fixture cleanup now terminates and drains the
validator before deleting its directory, including when an assertion fails.
This addresses a reachable test assumption; unavailable Windows job logs do not
establish that it caused a running CI job to stall.

## Recovery boundary corrections

If the process dies after moving the previous rollback snapshot to `obsolete`
but before publishing the new snapshot, recovery restores that previous rollback
point as well as the uncommitted package set. A SIGKILL regression verifies that
the current complete version reopens and the earlier complete version remains
available to explicit rollback. Explicit rollback first removes unused obsolete
bytes, so partially completed cleanup from a committed operation cannot become
a false rollback snapshot.

CLI failures preserve only the supported `recoveryPending` and positive
`validationPid` fields from error details; arbitrary details and causes are not
serialized. Borrowed profile leases remain caller-owned, compare canonical paths
through directory aliases, and must hold the validation lease while startup
recovers any interrupted journal. The ordinary boot API never skips recovery
merely because its lease was supplied by an embedding caller; the isolated
installation probe retains its separate internal startup primitive.

## Validation-exit ownership race

A deterministic fault-injection regression exercises the real installer and
validation child, injecting SQLite BUSY only at the first post-validation probe
reacquisition and allowing the outer recovery retry. Before the correction,
recovery completed but the transient CONFLICT masked the original activation
PRECONDITION_FAILED. The installer now preserves that activation failure while
retrying ownership. A second schedule keeps both attempts busy and verifies that
recoveryPending remains explicit, with the new package state and journal untouched
until exclusive recovery is possible. This is reproduced scheduling evidence,
not a claim that this race occurred in a Windows CI run.

## Windows CI ownership and fixture follow-up (2026-11-10)

The `b350e2b` Windows run logged three SQLite cleanup `EBUSY` failures and a
borrowed-profile alias `CONFLICT` before cancellation; package smoke never ran.
This follow-up closes the applications before deleting their settings trees in
the affected MCP and settings-only fixtures. It also uses `realpathSync.native`
for `ownsProfile`, matching the native resolver used by `fs.promises.realpath`
when the lease is acquired (including Windows short-name aliases), and asserts
ownership through both the original and alias paths and after release.

On Linux with Node 26.13.0 and the lockfile dependencies, the three affected
suites passed 48/48; the rebuilt full suite passed 605 with 2 conditional skips
(607 total). Native Windows/macOS CI remains a separate gate, not inferred from
these Linux results. No live PDF fidelity, cross-account acceptance or binary
redistribution claim is added.
The 87-file isolated package smoke also passed after setting a writable local
npm cache; its first attempt could not create this executor's default cache.

## Review follow-up (2026-11-11)

Host profile readers now coexist across distinct stores. Startup preparation and
recovery serialize behind the writer gate; live readers retain SQLite read
transactions, and installation requires an exclusive transaction. Profile locks
are never unlinked. Old binaries must not modify a profile used by these readers.
The validator probe handoff remains exclusive and unchanged.

pnpm 11.25.0 is a locked development dependency; its script runs through the
current Node executable, avoiding global PATH assumptions and Windows script
launch differences. Missing external pnpm is COMPONENT_MISSING before staging.
Read-only list no longer prepares or recovers a profile. CLI option keys are
explicit; managed configs replace/remove their own exact entries; source cleanup
preserves current and rollback references. Rollback refuses post-operation config
changes unless explicitly confirmed. No record/source-data deletion is added.

## 并发启动修正（2026-11-13）

宿主争用准备 gate 时采用 20–50 ms 抖动重试，总等待上限 5 秒；
不重试非冲突错误，不改变安装器的立即拒绝行为。回归用 4 个独立
进程通过 IPC 屏障同时启动不同 store，覆盖空和已初始化 profile，
全部成功后仍验证安装器不能写入。验证基于 Node 24.22.1 兼容线、
Linux 和本地已有 DSH bundle；不代表 Node 26 或其他平台验收。

合并 main 9f135c8 后重新构建 DSH/Web，profile-sharing、plugin-install、
operation-catalog、mcp 四组共 55/55 通过。未执行原生 PDF/OCR、付费模型或跨平台验收。
