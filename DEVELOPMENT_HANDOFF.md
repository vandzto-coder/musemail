# Muse Workbench development handoff

## Current source baseline

- Application version: Mailspring-compatible 2.0.3.
- Upstream source baseline: c1b76cb4f8e04be963a77c6249ce17207964c2d7 (2.0.3).
- The repository includes the current Muse Workbench source changes, root and app dependency lockfiles, build scripts, protocol fixtures, unit tests, and isolated UI/E2E tests.
- No client build was run for this handoff.

## rev-003 isolated integration status

- Test repository: vandzto-coder/muse-snapshot-test-, branch snapshot.
- Accepted revision: 3.
- Commit SHA: 0972b2bb9046ea73d9f9e9fe2cb1bcc8f4891ed0.
- The packaged client automatic poll accepted the revision in an isolated synthetic profile.
- Before the delayed local E02 record was inserted, mk_E02 remained unmatched; it had no local Message mapping.
- After inserting the synthetic loc-e02 record into the isolated synthetic Inbox, the normal startup rematch made mk_E02 exact while the cached snapshot stayed at revision 3.
- The protocol E02 membership is only root_inbox; it is absent from dir_a.
- IMAP/SMTP sync was disabled in the isolated run. No production mailbox, formal work01 profile, real message database, or real PAT was included in the repository.

## Synthetic cloud verification

Use a Windows x64 runner for the packaged-client E2E test. It uses the checked-in revision 001–012 fixture data and a loopback mock API; it does not require GitHub credentials or a mail account.

1. Clone this repository and initialize the Mailsync submodule:
   git submodule update --init --recursive
2. Use Node.js >=22.12 and npm >=8, then run npm ci from the repository root. The root postinstall installs the locked app dependencies.
3. Run static and unit checks:
   npm run typecheck
   npm run lint:check
   npm test
4. Build the Windows package only when running packaged E2E:
   npm run build
5. Point the E2E harness at the built executable and run:
   PowerShell: $env:MUSE_WORKBENCH_E2E_EXECUTABLE = (Resolve-Path '.\artifacts\MuseWorkbench-win32-x64\MuseWorkbench.exe').Path
   node tests/muse-mail-wake-portable-e2e-v2.cjs

The E2E test writes reports and screenshots under artifacts/, which is ignored. Do not set MUSE_SNAPSHOT_PRODUCTION_FLOW_TEST=1 in public CI: that opt-in spec exercises production credential storage and a real GitHub test repository. The default CI path is synthetic-only.

## Mailsync submodule note

The current workspace has local Mailsync changes that are not a committed submodule revision. They are preserved as patches/mailsync-muse-workbench.patch so this repository does not point at an unavailable submodule commit. After submodule initialization, apply them with:

   git -C mailsync apply --check --unidiff-zero --ignore-space-change patches/mailsync-muse-workbench.patch
   git -C mailsync apply --unidiff-zero --ignore-space-change patches/mailsync-muse-workbench.patch

The patch contains message-scoped unread aggregate handling, the Muse executable-path allowance, Windows test harness support, and a synthetic scenario. The upstream submodule remains the source of record.

## Sensitive-data boundary

This public repository must contain only source and synthetic test material. Keep 1.TXT, PATs, user config, real mail, snapshots/bindings, databases, exports, build output, node_modules, logs, and temporary profiles outside Git.
