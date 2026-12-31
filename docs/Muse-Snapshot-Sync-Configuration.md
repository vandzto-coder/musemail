# Muse Workbench snapshot sync configuration

Automatic sync is off until the user enables it in **Muse snapshot status → Sync settings**. Manual local protocol-v1 import and the existing offline snapshot cache remain available.

## GitHub access

Create a fine-grained personal access token restricted to the one private repository and grant **Contents: Read-only**. Do not grant write access. Paste the PAT into the password field in the settings dialog. The application stores it through Electron `safeStorage` and the existing KeyManager credential vault; it does not put the plaintext token in the ordinary application settings, snapshot cache, sync log, or packaged build. Removing the PAT deletes its namespaced vault entry.

The repository owner, repository name, branch, work days, work hours, and intervals are ordinary non-secret preferences. Defaults are 09:00–18:00 on Monday–Friday, polling every 60 seconds in work hours and every 600 seconds outside them. The values can be adjusted in the dialog.

## Snapshot read and acceptance

The client resolves the configured branch to a commit SHA, then reads `manifest.json`, `directories.json`, `customers.json`, `projects.json`, and `mail_links.json` at that same immutable SHA. It uses an `If-None-Match` request for the manifest only when a validated cache, accepted commit SHA, and accepted snapshot digest still match. It verifies Git blob integrity, then applies protocol-v1 byte counts, SHA-256 values, schema, counts, and references before replacing the local snapshot envelope. The ETag, commit SHA, and accepted snapshot digest are saved only after the envelope commits. A higher revision is required for changed content; rollback and same-revision content changes are rejected.

The API read scope is limited to the configured repository. The client does not write to GitHub. Network and validation failures preserve the last accepted local snapshot and can be retried from the status panel.

## Status and time fields

The status panel reports last successful poll and snapshot generation separately. Protocol v1 does not provide a mail-analysis timestamp, so it is shown as unavailable. Candidate, ambiguous, conflict, and unmatched references are not promoted to virtual directories; only exact local matches are mounted. Unmatched entries are shown as waiting while the bound mailbox is syncing, as long-unmatched when the protocol mail date is over seven days old and mailbox sync is idle, or as unmatched for review when the mail date is missing or newer.

## Isolated acceptance setup

The test suite uses synthetic protocol-v1 fixtures and a local mock HTTP server. It does not need a GitHub account, mailbox account, production snapshot, or PAT. For visual acceptance, launch the Playwright Electron tests with a temporary config directory; do not set production repository credentials in test fixtures.
