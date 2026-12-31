import fs from 'fs';
import path from 'path';
import MailspringStore from 'mailspring-store';
import { CategoryStore, DatabaseStore, Message } from 'mailspring-exports';
import {
  MuseVirtualDirectory,
  MuseVirtualDirectoryData,
  parseMuseVirtualDirectoryData,
  resolveMuseMessages,
  rootsForRealFolder,
} from './muse-virtual-directory-model';
import {
  adaptProtocolV1Snapshot,
  loadProtocolV1Snapshot,
  loadProtocolV1SnapshotFromBuffers,
  LocalMessageIdentity,
  matchProtocolV1MailLinks,
  protocolV1FolderMountFromImapPath,
  protocolV1LocalMatchRecords,
  protocolV1SnapshotDecision,
  ProtocolV1Match,
  ProtocolV1Snapshot,
  resolveProtocolV1DirectoryAlias,
} from './muse-protocol-v1';

const EmptyData: MuseVirtualDirectoryData = { virtualRoots: [], mailMappings: [] };
const SNAPSHOT_FILES = [
  'manifest.json',
  'directories.json',
  'customers.json',
  'projects.json',
  'mail_links.json',
];
const LOCAL_BINDING_FILE = 'protocol-v1-binding.json';

interface LocalProtocolBinding {
  mailbox_key: string;
  account_id: string;
}

interface RematchContext {
  snapshot: ProtocolV1Snapshot;
  binding: LocalProtocolBinding;
  snapshotSourceScopeKey: string | null;
  activeRemoteSourceScopeKey: string | null;
}

type MatchPersistenceStatus =
  | 'idle'
  | 'pending'
  | 'complete'
  | 'database-read-failed'
  | 'match-state-write-failed';

export class MuseVirtualDirectorySnapshotError extends Error {
  constructor(readonly stageCode: string) {
    super(stageCode);
    this.name = 'MuseVirtualDirectorySnapshotError';
  }
}

function parseBinding(value: unknown): LocalProtocolBinding {
  const binding = value as Partial<LocalProtocolBinding>;
  if (
    !binding ||
    typeof binding !== 'object' ||
    typeof binding.mailbox_key !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(binding.mailbox_key) ||
    typeof binding.account_id !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(binding.account_id)
  ) {
    throw new Error('binding must contain a mailbox_key and local account_id.');
  }
  return { mailbox_key: binding.mailbox_key, account_id: binding.account_id };
}

function writeJsonAtomically(filePath: string, value: unknown) {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(value), { encoding: 'utf8', flag: 'wx' });
  fs.renameSync(tempPath, filePath);
}

function decodeCachedSnapshot(filePath: string): {
  files: Record<string, Buffer>;
  sourceScopeKey: string | null;
} | null {
  if (!fs.existsSync(filePath)) return null;
  const envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (envelope?.version !== 1 || !envelope.files || typeof envelope.files !== 'object') {
    throw new Error('cached snapshot envelope is invalid.');
  }
  const files: Record<string, Buffer> = {};
  for (const filename of SNAPSHOT_FILES) {
    const encoded = envelope.files[filename];
    if (typeof encoded !== 'string') throw new Error(`cached ${filename} is missing.`);
    const buffer = Buffer.from(encoded, 'base64');
    if (buffer.toString('base64') !== encoded) throw new Error(`cached ${filename} is invalid.`);
    files[filename] = buffer;
  }
  return {
    files,
    sourceScopeKey: typeof envelope.sourceScopeKey === 'string' ? envelope.sourceScopeKey : null,
  };
}

function encodeSnapshotFiles(directory: string) {
  const files: Record<string, string> = {};
  for (const filename of SNAPSHOT_FILES) {
    files[filename] = fs.readFileSync(path.join(directory, filename)).toString('base64');
  }
  return { version: 1, sourceScopeKey: null, files };
}

function encodeSnapshotBuffers(
  files: Record<string, Buffer>,
  sourceScopeKey: string | null = null
) {
  const encoded: Record<string, string> = {};
  for (const filename of ['manifest.json', ...SNAPSHOT_FILES]) {
    if (!Buffer.isBuffer(files[filename])) {
      throw new Error(`snapshot file ${filename} is missing.`);
    }
    encoded[filename] = files[filename].toString('base64');
  }
  return { version: 1, sourceScopeKey, files: encoded };
}

export class MuseVirtualDirectoryStore extends MailspringStore {
  private _data: MuseVirtualDirectoryData = EmptyData;
  private _legacyData: MuseVirtualDirectoryData = EmptyData;
  private _snapshot: ProtocolV1Snapshot | null = null;
  private _snapshotSourceScopeKey: string | null = null;
  private _activeRemoteSourceScopeKey: string | null = null;
  private _matches: ProtocolV1Match[] = [];
  private _pendingMountIds: string[] = [];
  private _binding: LocalProtocolBinding | null = null;
  private _watchers: fs.FSWatcher[] = [];
  private _reloadTimer?: NodeJS.Timeout;
  private _rematchTimer?: NodeJS.Timeout;
  private _databaseUnsubscribe?: () => void;
  private _categoryUnsubscribe?: () => void;
  private _rematching = false;
  private _rematchAgain = false;
  private _matchedSnapshot: ProtocolV1Snapshot | null = null;
  private _matchedAccountId: string | null = null;
  private _matchedSourceScopeKey: string | null = null;
  private _matchPersistenceStatus: MatchPersistenceStatus = 'idle';
  private _museDirectory: string;
  private _snapshotDirectory: string;
  private _cacheFile: string;
  private _matchesFile: string;

  constructor(configDirectory = AppEnv.getConfigDirPath()) {
    super();
    this._museDirectory = path.join(configDirectory, 'muse');
    this._snapshotDirectory = path.join(this._museDirectory, 'protocol-v1');
    this._cacheFile = path.join(this._museDirectory, 'protocol-v1-cache.json');
    this._matchesFile = path.join(this._museDirectory, 'protocol-v1-match-state.json');
    fs.mkdirSync(this._snapshotDirectory, { recursive: true });
    this._loadLastAcceptedSnapshot();
    this._reloadLegacyData();
    this.reload();
    this._databaseUnsubscribe = DatabaseStore.listen((change) => {
      if (change.objectClass === Message) this._scheduleRematch();
    });
    this._categoryUnsubscribe = CategoryStore.listen(() => this._scheduleRematch());
    this._watchDirectory(this._museDirectory);
    this._watchDirectory(this._snapshotDirectory);
  }

  private _watchDirectory(directory: string) {
    try {
      this._watchers.push(
        fs.watch(directory, () => {
          clearTimeout(this._reloadTimer);
          this._reloadTimer = setTimeout(() => this.reload(), 250);
        })
      );
    } catch (error) {
      console.warn(`Muse protocol watcher unavailable: ${error}`);
    }
  }

  data() {
    return this.boundSnapshot() ? this._data : this._legacyData;
  }

  pendingMountIds() {
    return this.boundSnapshot() ? [...this._pendingMountIds] : [];
  }

  matchRecords() {
    return this.boundSnapshot() ? this._matches.map((match) => ({ ...match })) : [];
  }

  /** True only after local matching completed for the currently bound snapshot and source. */
  matchesCurrentSnapshot() {
    const bound = this.boundSnapshot();
    return Boolean(
      bound &&
      this._matchedSnapshot === bound.snapshot &&
      this._matchedAccountId === bound.accountId &&
      this._matchedSourceScopeKey === this._snapshotSourceScopeKey
    );
  }

  matchPersistenceStatus() {
    return this._matchPersistenceStatus;
  }

  protocolSnapshotRevision() {
    return this.boundSnapshot()?.snapshot.manifest.revision ?? null;
  }

  bindingIdentity() {
    return this._binding ? { ...this._binding } : null;
  }

  sourceScopeKey() {
    return this._snapshotSourceScopeKey;
  }

  activeRemoteSourceScopeKey() {
    return this._activeRemoteSourceScopeKey;
  }

  setActiveRemoteSourceScope(scopeKey: string | null) {
    if (this._activeRemoteSourceScopeKey === scopeKey) return;
    this._activeRemoteSourceScopeKey = scopeKey;
    this._prepareBoundSnapshot();
  }

  acceptRemoteSnapshotBuffers(
    files: Record<string, Buffer>,
    options: { sourceScopeKey?: string | null; replaceExisting?: boolean } = {}
  ) {
    if (
      options.sourceScopeKey != null &&
      options.sourceScopeKey !== this._activeRemoteSourceScopeKey
    ) {
      throw new MuseVirtualDirectorySnapshotError('snapshot-cache-source-scope-changed');
    }
    let next: ProtocolV1Snapshot;
    try {
      next = loadProtocolV1SnapshotFromBuffers(files);
    } catch {
      throw new MuseVirtualDirectorySnapshotError('snapshot-cache-validation-failed');
    }
    if (!this._binding) {
      throw new MuseVirtualDirectorySnapshotError('snapshot-cache-binding-missing');
    }
    if (next.manifest.mailbox_key !== this._binding.mailbox_key) {
      throw new MuseVirtualDirectorySnapshotError('snapshot-cache-mailbox-mismatch');
    }
    const decision = options.replaceExisting
      ? 'accept'
      : protocolV1SnapshotDecision(this._snapshot, next);
    if (decision !== 'accept' && decision !== 'same') return decision;

    // The five original buffers are encoded into one atomically replaced cache file. The UI
    // observes the new snapshot only after the complete validated envelope is durable.
    try {
      writeJsonAtomically(
        this._cacheFile,
        encodeSnapshotBuffers(files, options.sourceScopeKey || null)
      );
    } catch {
      throw new MuseVirtualDirectorySnapshotError('snapshot-cache-write-failed');
    }
    if (decision === 'accept') {
      this._snapshot = next;
      this._snapshotSourceScopeKey = options.sourceScopeKey || null;
      this._prepareBoundSnapshot();
    } else if (
      options.sourceScopeKey !== undefined &&
      this._snapshotSourceScopeKey !== options.sourceScopeKey
    ) {
      this._snapshotSourceScopeKey = options.sourceScopeKey;
      this._prepareBoundSnapshot();
    }
    return decision;
  }

  /** A validated, account-bound view for Workbench screens. No unbound or rejected snapshot
   * data is exposed to UI components. */
  boundSnapshot() {
    const snapshot = this._snapshot;
    const binding = this._binding;
    if (!snapshot || !binding || !this._isSnapshotBoundToCurrentContext(snapshot, binding)) {
      return null;
    }
    return { snapshot, accountId: binding.account_id };
  }

  private _isSnapshotBoundToCurrentContext(
    snapshot = this._snapshot,
    binding = this._binding,
    snapshotSourceScopeKey = this._snapshotSourceScopeKey,
    activeRemoteSourceScopeKey = this._activeRemoteSourceScopeKey
  ) {
    return Boolean(
      snapshot &&
      binding &&
      snapshot.manifest.mailbox_key === binding.mailbox_key &&
      (snapshotSourceScopeKey == null || snapshotSourceScopeKey === activeRemoteSourceScopeKey)
    );
  }

  private _captureRematchContext(): RematchContext | null {
    if (!this._isSnapshotBoundToCurrentContext() || !this._snapshot || !this._binding) return null;
    return {
      snapshot: this._snapshot,
      binding: this._binding,
      snapshotSourceScopeKey: this._snapshotSourceScopeKey,
      activeRemoteSourceScopeKey: this._activeRemoteSourceScopeKey,
    };
  }

  private _isRematchContextCurrent(context: RematchContext) {
    return (
      context.snapshot === this._snapshot &&
      context.binding === this._binding &&
      context.snapshotSourceScopeKey === this._snapshotSourceScopeKey &&
      context.activeRemoteSourceScopeKey === this._activeRemoteSourceScopeKey &&
      this._isSnapshotBoundToCurrentContext(
        context.snapshot,
        context.binding,
        context.snapshotSourceScopeKey,
        context.activeRemoteSourceScopeKey
      )
    );
  }

  reload() {
    this._reloadLegacyData();
    this._readBinding();
    this._tryImportSnapshot();
    this._prepareBoundSnapshot();
  }

  private _reloadLegacyData() {
    const filePath = path.join(this._museDirectory, 'virtual-folders.json');
    if (!fs.existsSync(filePath)) {
      this._legacyData = EmptyData;
      return;
    }
    try {
      this._legacyData = parseMuseVirtualDirectoryData(
        JSON.parse(fs.readFileSync(filePath, 'utf8'))
      );
    } catch (error) {
      // Keep the last valid mock tree while it is being edited.
      console.error(`Unable to load Muse virtual folders: ${error}`);
    }
  }

  private _readBinding() {
    const filePath = path.join(this._museDirectory, LOCAL_BINDING_FILE);
    const previousBinding = this._binding;
    if (!fs.existsSync(filePath)) {
      this._binding = null;
      if (previousBinding) this._clearMatchedView();
      return;
    }
    try {
      const nextBinding = parseBinding(JSON.parse(fs.readFileSync(filePath, 'utf8')));
      this._binding = nextBinding;
      if (
        !previousBinding ||
        previousBinding.account_id !== nextBinding.account_id ||
        previousBinding.mailbox_key !== nextBinding.mailbox_key
      ) {
        this._clearMatchedView();
      }
    } catch (error) {
      this._binding = null;
      if (previousBinding) this._clearMatchedView();
      console.error(`Muse protocol local binding is invalid: ${error}`);
    }
  }

  private _clearMatchedView() {
    this._data = EmptyData;
    this._matches = [];
    this._pendingMountIds = [];
    this._matchedSnapshot = null;
    this._matchedAccountId = null;
    this._matchedSourceScopeKey = null;
    this._matchPersistenceStatus = 'idle';
  }

  private _loadLastAcceptedSnapshot() {
    try {
      const cached = decodeCachedSnapshot(this._cacheFile);
      if (cached) {
        this._snapshot = loadProtocolV1SnapshotFromBuffers(cached.files);
        this._snapshotSourceScopeKey = cached.sourceScopeKey;
      }
    } catch (error) {
      // A corrupt cache must not be used. A complete incoming snapshot can replace it below.
      console.error(`Muse protocol local cache is invalid: ${error}`);
    }
  }

  private _tryImportSnapshot() {
    if (
      !SNAPSHOT_FILES.every((filename) =>
        fs.existsSync(path.join(this._snapshotDirectory, filename))
      )
    ) {
      return;
    }
    try {
      const next = loadProtocolV1Snapshot(this._snapshotDirectory);
      const decision = protocolV1SnapshotDecision(this._snapshot, next);
      if (decision === 'same' && this._snapshotSourceScopeKey == null) return;
      if (decision !== 'accept') {
        console.warn(`Muse protocol snapshot rejected: ${decision}.`);
        return;
      }
      const cacheEnvelope = encodeSnapshotFiles(this._snapshotDirectory);
      writeJsonAtomically(this._cacheFile, cacheEnvelope);
      this._snapshot = next;
      this._snapshotSourceScopeKey = null;
    } catch (error) {
      // Import is atomic: an invalid batch never replaces the last accepted snapshot.
      console.error(`Muse protocol snapshot rejected: ${error}`);
    }
  }

  private _prepareBoundSnapshot() {
    if (!this._isSnapshotBoundToCurrentContext()) {
      this._data = this._legacyData;
      this._matches = [];
      this._pendingMountIds = [];
      this._matchedSnapshot = null;
      this._matchedAccountId = null;
      this._matchedSourceScopeKey = null;
      this._matchPersistenceStatus = 'idle';
      this.trigger();
      return;
    }
    this._migrateCollapsedDirectoryKeys();
    const accountId = this._binding.account_id;
    const folders = this._foldersForAccount(accountId);
    const adapted = adaptProtocolV1Snapshot(this._snapshot, [], accountId, folders);
    this._pendingMountIds = adapted.pendingMountIds;
    this._scheduleRematch();
    this.trigger();
  }

  private _migrateCollapsedDirectoryKeys() {
    if (!this._snapshot || !this._binding || !AppEnv.savedState.sidebarKeysCollapsed) return;
    for (const alias of this._snapshot.dir_aliases) {
      const fromKey = `muse-virtual-${this._binding.account_id}-${alias.from_dir_id}`;
      const toKey = `muse-virtual-${this._binding.account_id}-${alias.to_dir_id}`;
      if (
        AppEnv.savedState.sidebarKeysCollapsed[fromKey] !== undefined &&
        AppEnv.savedState.sidebarKeysCollapsed[toKey] === undefined
      ) {
        AppEnv.savedState.sidebarKeysCollapsed[toKey] =
          AppEnv.savedState.sidebarKeysCollapsed[fromKey];
      }
    }
  }

  private _foldersForAccount(accountId: string) {
    return CategoryStore.categories(accountId).map((category) =>
      protocolV1FolderMountFromImapPath(category)
    );
  }

  private _scheduleRematch() {
    this._matchPersistenceStatus = 'pending';
    this._matchedSnapshot = null;
    this._matchedAccountId = null;
    this._matchedSourceScopeKey = null;
    clearTimeout(this._rematchTimer);
    this._rematchTimer = setTimeout(() => this._runRematch(), 300);
  }

  private _findLocalMessages(accountId: string) {
    return DatabaseStore.findAll<Message>(Message, { accountId }).background();
  }

  private async _runRematch() {
    if (this._rematching) {
      this._rematchAgain = true;
      return;
    }
    this._rematching = true;
    let failureStage: 'database-read' | 'match-state-write' | null = null;
    try {
      do {
        this._rematchAgain = false;
        const context = this._captureRematchContext();
        if (!context) {
          this._clearMatchedView();
          this._data = this._legacyData;
          this.trigger();
          continue;
        }

        failureStage = 'database-read';
        const messages = await this._findLocalMessages(context.binding.account_id);
        if (!this._isRematchContextCurrent(context)) {
          this._rematchAgain = true;
          continue;
        }
        const localMessages: LocalMessageIdentity[] = messages.map((message) => ({
          id: message.id,
          accountId: message.accountId,
          headerMessageId: message.headerMessageId,
          from: (message.from || []).map((contact) => ({ email: contact.email })),
          subject: message.subject,
          date: message.date,
          // Message.date can fall back to IMAP delivery time; v1 has no persisted provenance bit.
          dateEstimated: true,
          draft: message.draft,
          deletedStub: message.id?.startsWith('deleted-'),
        }));
        const matches = matchProtocolV1MailLinks(
          context.snapshot,
          localMessages,
          context.binding.mailbox_key,
          context.binding.account_id
        );
        const adapted = adaptProtocolV1Snapshot(
          context.snapshot,
          matches,
          context.binding.account_id,
          this._foldersForAccount(context.binding.account_id)
        );
        if (!this._isRematchContextCurrent(context)) {
          this._rematchAgain = true;
          continue;
        }
        failureStage = 'match-state-write';
        const persisted = this._persistMatches(context, matches);
        if (persisted === 'stale') {
          this._rematchAgain = true;
          continue;
        }
        if (persisted === 'failed') {
          this._matchPersistenceStatus = 'match-state-write-failed';
          this.trigger();
          break;
        }
        this._matches = matches;
        this._data = adapted.data;
        this._pendingMountIds = adapted.pendingMountIds;
        this._matchedSnapshot = context.snapshot;
        this._matchedAccountId = context.binding.account_id;
        this._matchedSourceScopeKey = context.snapshotSourceScopeKey;
        this._matchPersistenceStatus = 'complete';
        this.trigger();
      } while (this._rematchAgain);
    } catch (error) {
      // The real mailbox is never modified by this read-only feature.
      this._matchPersistenceStatus =
        failureStage === 'match-state-write' ? 'match-state-write-failed' : 'database-read-failed';
      console.error(`Muse protocol local matching could not complete: ${error}`);
      this.trigger();
    } finally {
      this._rematching = false;
      if (this._rematchAgain) this._scheduleRematch();
    }
  }

  private _persistMatches(context: RematchContext, matches: ProtocolV1Match[]) {
    if (!this._isRematchContextCurrent(context)) return 'stale' as const;
    try {
      const records = {
        ...protocolV1LocalMatchRecords(context.snapshot, matches),
        account_id: context.binding.account_id,
        source_scope_key: context.snapshotSourceScopeKey,
        snapshot_digest: context.snapshot.snapshotDigest,
      };
      if (!this._isRematchContextCurrent(context)) return 'stale' as const;
      const serialized = JSON.stringify(records);
      if (
        fs.existsSync(this._matchesFile) &&
        fs.readFileSync(this._matchesFile, 'utf8') === serialized
      ) {
        return 'saved' as const;
      }
      writeJsonAtomically(this._matchesFile, records);
      return this._isRematchContextCurrent(context) ? ('saved' as const) : ('stale' as const);
    } catch (error) {
      console.error(`Muse protocol local match state could not be saved: ${error}`);
      return 'failed' as const;
    }
  }

  rootsForRealFolder(
    realFolderId: string,
    realFolderPath: string,
    accountId: string,
    role?: string
  ) {
    return rootsForRealFolder(this.data(), realFolderId, realFolderPath, accountId, role);
  }

  resolve(museMailIds: string[]) {
    return resolveMuseMessages(museMailIds, this.data().mailMappings);
  }

  canonicalDirectoryId(directoryId: string) {
    const bound = this.boundSnapshot();
    if (!bound) {
      return this._legacyData.virtualRoots.some((node) => node.id === directoryId)
        ? directoryId
        : null;
    }
    const { snapshot } = bound;
    if (snapshot.tombstones.some((entry) => entry.dir_id === directoryId)) return null;
    const alias = snapshot.dir_aliases.find((entry) => entry.from_dir_id === directoryId);
    if (alias) return resolveProtocolV1DirectoryAlias(snapshot, directoryId);
    const existsInLegacyTree = (nodes: MuseVirtualDirectory[]): boolean =>
      nodes.some(
        (node) =>
          node.id === directoryId ||
          (Array.isArray(node.children) && existsInLegacyTree(node.children))
      );
    return snapshot.directories.some((entry) => entry.dir_id === directoryId)
      ? directoryId
      : existsInLegacyTree(this._legacyData.virtualRoots)
        ? directoryId
        : null;
  }

  dispose() {
    this._watchers.forEach((watcher) => watcher.close());
    this._databaseUnsubscribe?.();
    this._categoryUnsubscribe?.();
    clearTimeout(this._reloadTimer);
    clearTimeout(this._rematchTimer);
  }
}

export default new MuseVirtualDirectoryStore();
