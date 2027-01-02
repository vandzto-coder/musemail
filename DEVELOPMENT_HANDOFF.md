# Muse Workbench development handoff

## 2027-01-02 latest Windows development status

- The current `main` source includes the portable tray icon and `.limit(0)` virtual-directory fix, exact-only Muse directory rendering, the Contacts enterprise-directory work, message-scoped reply/reply-all/forward targeting, and the latest Inbox/reader visibility fix.
- The enterprise directory reads a local CSV, supports department browsing and search, provides a re-import entry, and stores its data under the persistent per-account user directory. No online directory lookup was added.
- Returning from Contacts or Projects restores the prior mail perspective, selected virtual message, and reader content in the isolated run. Snapshot data remains read-only and no matching rules or snapshot protocol were changed.
- The latest blank-list regression came from `FixedMessageActions` lacking a React `displayName`, which caused `thread-list` package activation to fail and its list stylesheet to be removed. The component now has a name and is mounted through the Muse Workbench toolbar's dedicated injection role.

### Verification completed

- Built a Windows x64 portable package from the current source. The packaged TypeScript compilation completed successfully.
- Started the package headlessly with Playwright using a synthetic account, synthetic SQLite database, and synthetic revision-4 snapshot. Mail sync was disabled; HTTP(S) was blocked and the run made zero external network requests.
- Runtime navigation passed for Inbox, Sent, all four synthetic virtual directories, Contacts, and Projects. Inbox rendered and opened a two-message thread; Sent opened a one-message thread; virtual-directory list counts were 3, 3, 1, and 1. The three reply buttons appeared and were enabled on selected threads. Returning from Contacts and Projects restored the selected virtual mail. No renderer console errors or page errors were recorded. No reply action was invoked and no email was sent.
- `npm run typecheck` passed after changing its script to the Windows-compatible `tsc -p app/tsconfig.json --noEmit` form. ESLint passed on all changed TypeScript files. The full `npm run lint:check` still reports two Prettier errors in untouched onboarding files (`page-account-settings.tsx` and `page-initial-preferences.tsx`).
- The full `npm test` suite was not run in this handoff. Relevant enterprise-directory, message-action-target, contact-suggestion, and `.limit(0)` regression specs are in source for CI and local testing.
- A targeted Jasmine run was attempted with an isolated temporary profile, but the Electron test launcher exited 1 after database migration and before printing a suite summary. Do not treat that as a test pass; investigate the local Windows spec-launcher setup before relying on these unit results.
- Packaged build output and the headless runtime profile/report are under ignored `artifacts/`; they are not source and must not be committed.

### Known follow-up

- The three toolbar buttons were verified as rendered and enabled; the reply flows still need a dedicated isolated UI check that confirms each opens the intended composer target without sending.
- Local `app/spec/fixtures/emails/*_actual.html` files are test-generated mismatch outputs and may contain real mail content. Keep them out of Git.
- Mailsync submodule changes are carried by `patches/mailsync-muse-workbench.patch`; do not publish or retarget the submodule itself as part of this client-repository handoff.

### Restore and build on another Windows computer

1. Clone the private `vandzto-coder/musemail` repository and check out `main`.
2. Initialize the Mailsync submodule, then check and apply the repository patch:
   ```powershell
   git submodule update --init --recursive
   git -C mailsync apply --check --unidiff-zero --ignore-space-change ..\patches\mailsync-muse-workbench.patch
   git -C mailsync apply --unidiff-zero --ignore-space-change ..\patches\mailsync-muse-workbench.patch
   ```
3. Use Node.js >=22.12 and npm >=8, run `npm ci` at the repository root, then run `npm run typecheck`, `npm run lint:check`, and `npm test`.
4. Build to a new ignored output directory so any existing portable package remains untouched:
   ```powershell
   cd app\build
   $env:MUSE_WORKBENCH = '1'
   $env:MUSE_WORKBENCH_OUT_DIR = (Join-Path (Resolve-Path '..\..\artifacts').Path 'musemail-portable-win-x64')
   node .\build.js
   ```
5. For packaged E2E, return to the repository root, set `MUSE_WORKBENCH_E2E_EXECUTABLE` to the new `MuseWorkbench.exe`, and run the synthetic loopback test:
   ```powershell
   cd ..\..
   $env:MUSE_WORKBENCH_E2E_EXECUTABLE = (Resolve-Path '.\artifacts\musemail-portable-win-x64\MuseWorkbench-win32-x64\MuseWorkbench.exe').Path
   node .\tests\muse-mail-wake-portable-e2e-v2.cjs
   ```
   Do not enable the production-flow test or configure a real mailbox.

## Current source baseline

- Application version: Mailspring-compatible 2.0.3.
- Upstream source baseline: c1b76cb4f8e04be963a77c6249ce17207964c2d7 (2.0.3).
- The repository includes the current Muse Workbench source changes, root and app dependency lockfiles, build scripts, protocol fixtures, unit tests, and isolated UI/E2E tests.
- See the latest Windows build and runtime verification above.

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

   git -C mailsync apply --check --unidiff-zero --ignore-space-change ..\patches\mailsync-muse-workbench.patch
   git -C mailsync apply --unidiff-zero --ignore-space-change ..\patches\mailsync-muse-workbench.patch

The patch contains message-scoped unread aggregate handling, the Muse executable-path allowance, Windows test harness support, and a synthetic scenario. The upstream submodule remains the source of record.

## Sensitive-data boundary

This public repository must contain only source and synthetic test material. Keep 1.TXT, PATs, user config, real mail, snapshots/bindings, databases, exports, build output, node_modules, logs, and temporary profiles outside Git.
