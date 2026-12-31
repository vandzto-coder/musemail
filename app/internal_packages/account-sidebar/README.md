# Muse virtual directories

The account sidebar reads optional JSON from:

```text
<Muse Workbench user data directory>/muse/virtual-folders.json
```

On Windows, the packaged profile is under `%APPDATA%\Muse Workbench`; the development profile is `%APPDATA%\Muse Workbench-dev`. The sidebar watches the `muse` directory and reloads valid JSON after a file change. An invalid edit leaves the last valid tree visible.

The current prototype format follows `fixtures/virtual-folders.example.json`. `virtualRoots` attaches an arbitrary nested tree to any displayed real folder, including Inbox, Sent, Drafts, and user-created folders, using its local Mailspring `realFolderId` or `realFolderPath`. Child nodes inherit the mount point for display only. Their `museMailIds` resolve globally, so a virtual node can show messages from Inbox, Sent, and other folders together. The same external mail ID can appear in several virtual nodes. `mailMappings` maps external `museMailId` values to local `Message.id` values. This is an implementation fixture, not a final Muse protocol.

Each virtual perspective resolves only unique mappings. Missing and ambiguous mappings are left out and shown with a warning mark. A mapping whose local message has not synced yet stays out of the list; the local database subscription can pick it up when that message arrives. The real IMAP folder remains its original Mailspring perspective. Virtual nodes have no create, rename, delete, move, or drop operation, and edits to this JSON never create or change server folders or messages.

Thread rows are grouped by Mailspring's existing thread query, then their attached message metadata is filtered to the associated local message IDs. The reading pane applies the same filter to `MessageStore`, so another message in the same thread is not shown. Thread list dragging, swipe actions, context actions, and toolbars are suppressed in a virtual perspective. Opening a virtual message also does not mark the underlying thread as read automatically.

The fixture contains only synthetic identifiers. Replace its folder and message IDs with test IDs from a local development mailbox before expecting the tree to appear in the client.

## Muse protocol v1 local import

The protocol v1 importer is separate from the prototype file. Place the five unmodified files from one snapshot under:

```text
<Muse Workbench user data directory>/muse/protocol-v1/
```

The importer verifies the four byte counts and SHA-256 values from `manifest.json`, validates the complete graph, then stores one local last-valid cache. An incomplete or invalid update leaves that cached snapshot active. Lower revisions and equal revisions with different content are rejected. The directory watcher reloads a complete local update while the app is running.

Protocol v1 does not guess which local account corresponds to a `mailbox_key`. A local-only binding file must be created explicitly at `muse/protocol-v1-binding.json`:

```json
{
  "mailbox_key": "demo",
  "account_id": "local-mailspring-account-id"
}
```

The mailbox key must match the snapshot; `account_id` is the Mailspring account ID on this computer. The app searches only that account's local `Message` rows. It uses single-message `Message.id` values and does not use thread IDs, body text, or attachments. Because Mailspring does not persist whether `Message.date` came from the Date header or an IMAP delivery-time fallback, the app never uses that date alone to create a candidate. A Message-ID exact match can enter virtual folders; candidates and all other states remain in the local review state and do not appear as matched messages.

Snapshot data and matching state are stored locally. `protocol-v1-match-state.json` includes `mailbox_key`, `mail_key`, state, revision, and a local `Message.id` only for exact matches. It is not uploaded. Message database changes schedule a fresh matching pass, including when the snapshot revision has not changed. Physical folder placements resolve to one local Message row, while virtual directory references can share that message freely.

To check only the bundled synthetic fixture:

```text
node scripts/muse-protocol-v1-pairing-stats.mjs --synthetic
```

The utility can also read a specified local database in SQLite read-only mode and prints only aggregate counts. Real mailbox runs require the explicit `--allow-real-local-data` flag and are not part of automated tests.

The same utility accepts Muse's `kind: "pairing_trial"` export without converting it to the five-file protocol snapshot. `--discover-account-id` compares exact Message-ID overlaps across local account IDs and reports only account IDs and counts. A real trial run reads only `Message.id`, account ID, Message-ID, date, subject, draft flag, and the `from` JSON path; `MessageFolder` is queried only for exact matches and only to count distinct folder positions. No mapping is written to the app profile or mailbox.
