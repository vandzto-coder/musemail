import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import MailspringStore from 'mailspring-store';
import { FolderSyncProgressStore } from 'mailspring-exports';
import KeyManager, { secureStorage } from '../../../src/key-manager';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import { createElectronMainGitHubFetcher, GitHubSnapshotClient } from './github-snapshot-client';
import {
  defaultSnapshotSyncSettings,
  MuseSnapshotSyncCoordinator,
  normalizeSnapshotSyncSettings,
  PersistedSnapshotSyncState,
  snapshotNextPollDelayMs,
  SnapshotMatchSummary,
  SnapshotSyncKind,
  SnapshotSyncLogEvent,
  SnapshotSyncSettings,
  SnapshotSyncStatus,
  summarizeSnapshotMatches,
  snapshotSyncScopeKey,
  snapshotSyncRevisionScopeKey,
  snapshotDataIsStale,
  sanitizeSnapshotSyncLogExport,
} from './snapshot-sync';

const SETTINGS_KEY = 'muse-workbench.snapshot-sync.settings';
const STATE_KEY = 'muse-workbench.snapshot-sync.state';
const PAT_KEY = 'muse-workbench-github-read-only-pat';
const TOKEN_EPOCH_KEY = 'muse-workbench.snapshot-sync.token-epoch';
const LOG_FILE = 'muse-snapshot-sync.log';
const LOG_MAX_BYTES = 512 * 1024;
const LOG_MAX_LINES = 500;

const defaultState = (): PersistedSnapshotSyncState => ({
  scopeKey: null,
  revisionScopeKey: null,
  acceptedRevision: null,
  acceptedEtag: null,
  acceptedCommitSha: null,
  acceptedSnapshotDigest: null,
  lastAttemptAt: null,
  lastSuccessfulPollAt: null,
  lastKind: 'unconfigured',
  lastDetailCode: null,
});

function safeString(value: unknown) {
  return typeof value === 'string' ? value : null;
}

class AppConfigSyncState {
  private _logPath = path.join(AppEnv.getConfigDirPath(), 'muse', LOG_FILE);

  logPath() {
    return this._logPath;
  }

  load(): PersistedSnapshotSyncState {
    const value = AppEnv.config.get(STATE_KEY) as Partial<PersistedSnapshotSyncState> | null;
    const kinds: SnapshotSyncKind[] = [
      'unconfigured',
      'checking',
      'normal',
      'offline-cache',
      'authentication-required',
      'rate-limited',
      'snapshot-corrupt',
      'sync-error',
    ];
    return {
      scopeKey: safeString(value?.scopeKey),
      revisionScopeKey: safeString(value?.revisionScopeKey),
      acceptedRevision: Number.isSafeInteger(value?.acceptedRevision)
        ? Number(value?.acceptedRevision)
        : null,
      acceptedEtag: safeString(value?.acceptedEtag),
      acceptedCommitSha: safeString(value?.acceptedCommitSha),
      acceptedSnapshotDigest: safeString(value?.acceptedSnapshotDigest),
      lastAttemptAt: Number.isFinite(value?.lastAttemptAt) ? Number(value.lastAttemptAt) : null,
      lastSuccessfulPollAt: Number.isFinite(value?.lastSuccessfulPollAt)
        ? Number(value.lastSuccessfulPollAt)
        : null,
      lastKind: kinds.includes(value?.lastKind) ? value.lastKind : 'unconfigured',
      lastDetailCode: safeString(value?.lastDetailCode),
    };
  }

  save(state: PersistedSnapshotSyncState) {
    AppEnv.config.set(STATE_KEY, {
      scopeKey: state.scopeKey,
      revisionScopeKey: state.revisionScopeKey,
      acceptedRevision: state.acceptedRevision,
      acceptedEtag: state.acceptedEtag,
      acceptedCommitSha: state.acceptedCommitSha,
      acceptedSnapshotDigest: state.acceptedSnapshotDigest,
      lastAttemptAt: state.lastAttemptAt,
      lastSuccessfulPollAt: state.lastSuccessfulPollAt,
      lastKind: state.lastKind,
      lastDetailCode: state.lastDetailCode,
    });
  }

  appendLog(event: SnapshotSyncLogEvent) {
    try {
      fs.mkdirSync(path.dirname(this._logPath), { recursive: true });
      const line = `${JSON.stringify(event)}\n`;
      if (fs.existsSync(this._logPath) && fs.statSync(this._logPath).size > LOG_MAX_BYTES) {
        const retained = fs
          .readFileSync(this._logPath, 'utf8')
          .split('\n')
          .filter(Boolean)
          .slice(-LOG_MAX_LINES);
        fs.writeFileSync(this._logPath, `${retained.join('\n')}\n`, 'utf8');
      }
      fs.appendFileSync(this._logPath, line, 'utf8');
    } catch {
      // Diagnostics must never stop email sync or alter the accepted snapshot.
    }
  }
}

class AppCredentialTokenStore {
  async available() {
    return secureStorage.isAvailable();
  }

  async read() {
    if (!(await secureStorage.isAvailable())) throw new Error('secure-storage-unavailable');
    const token = await KeyManager.getPassword(PAT_KEY);
    return typeof token === 'string' && token ? token : null;
  }

  async write(token: string) {
    if (!(await secureStorage.isAvailable())) throw new Error('secure-storage-unavailable');
    await KeyManager.replacePassword(PAT_KEY, token);
    const saved = await KeyManager.getPassword(PAT_KEY);
    if (saved !== token) throw new Error('secure-storage-verification-failed');
  }

  async clear() {
    if (!(await secureStorage.isAvailable())) throw new Error('secure-storage-unavailable');
    await KeyManager.deletePassword(PAT_KEY);
  }
}

export class MuseSnapshotSyncStore extends MailspringStore {
  private _stateStore = new AppConfigSyncState();
  private _tokenStore = new AppCredentialTokenStore();
  private _settings = this._readSettings();
  private _coordinator: MuseSnapshotSyncCoordinator;
  private _status: SnapshotSyncStatus;
  private _started = false;
  private _timer: NodeJS.Timeout | null = null;
  private _run: Promise<SnapshotSyncStatus> | null = null;
  private _virtualStoreUnsubscribe: (() => void) | null = null;

  constructor() {
    super();
    MuseVirtualDirectoryStore.setActiveRemoteSourceScope(this._sourceScopeKey());
    this._coordinator = new MuseSnapshotSyncCoordinator({
      api: new GitHubSnapshotClient(createElectronMainGitHubFetcher()),
      cache: {
        current: () => MuseVirtualDirectoryStore.boundSnapshot()?.snapshot || null,
        sourceScopeKey: () => MuseVirtualDirectoryStore.sourceScopeKey(),
        accept: (files, options) =>
          MuseVirtualDirectoryStore.acceptRemoteSnapshotBuffers(files, {
            sourceScopeKey: options?.sourceScopeKey,
            replaceExisting: options?.replaceExisting,
          }),
      },
      state: this._stateStore,
      token: this._tokenStore,
      settings: () => this._settings,
      scopeKey: () => this._sourceScopeKey(),
      revisionScopeKey: () => this._revisionScopeKey(),
      onStatus: (status) => {
        this._status = status;
        this.trigger();
      },
    });
    this._status = this._coordinator.status();
    this._virtualStoreUnsubscribe = MuseVirtualDirectoryStore.listen(() => {
      this._refreshSourceScope();
    });
  }

  private _sourceScopeKey(settings = this._settings) {
    const binding = MuseVirtualDirectoryStore.bindingIdentity();
    const tokenEpoch = safeString(AppEnv.config.get(TOKEN_EPOCH_KEY)) || 'initial';
    return snapshotSyncScopeKey(
      settings,
      binding?.mailbox_key || null,
      binding?.account_id || null,
      tokenEpoch
    );
  }

  private _revisionScopeKey(settings = this._settings) {
    const binding = MuseVirtualDirectoryStore.bindingIdentity();
    return snapshotSyncRevisionScopeKey(
      settings,
      binding?.mailbox_key || null,
      binding?.account_id || null
    );
  }

  private _refreshSourceScope(force = false) {
    const nextScope = this._sourceScopeKey();
    const currentScope = MuseVirtualDirectoryStore.activeRemoteSourceScopeKey();
    if (currentScope !== nextScope) MuseVirtualDirectoryStore.setActiveRemoteSourceScope(nextScope);
    if (currentScope === nextScope && !force) return;
    this._coordinator.refreshScope();
    this._status = this._coordinator.status();
    this.trigger();
  }

  private _readSettings() {
    const saved = AppEnv.config.get(SETTINGS_KEY);
    return normalizeSnapshotSyncSettings(saved || defaultSnapshotSyncSettings());
  }

  settings() {
    return { ...this._settings, workDays: [...this._settings.workDays] };
  }

  status() {
    return { ...this._status };
  }

  matchSummary(): SnapshotMatchSummary | null {
    const bound = MuseVirtualDirectoryStore.boundSnapshot();
    if (!bound) return null;
    return summarizeSnapshotMatches(
      bound.snapshot,
      MuseVirtualDirectoryStore.matchRecords(),
      FolderSyncProgressStore.isSyncingAccount(bound.accountId)
    );
  }

  stale(now = Date.now()) {
    return snapshotDataIsStale(this._status.snapshotUpdatedAt, now);
  }

  async hasSavedToken() {
    try {
      return Boolean(await this._tokenStore.read());
    } catch {
      return false;
    }
  }

  async saveConfiguration(settings: SnapshotSyncSettings, token?: string) {
    // Invalidate an old request before the asynchronous credential write can yield control back
    // to it. The new scope is committed below only after secure storage succeeds.
    this._coordinator.invalidateInFlight();
    const normalized = normalizeSnapshotSyncSettings(settings);
    if (normalized.enabled && (!normalized.owner || !normalized.repository || !normalized.branch)) {
      throw new Error('请填写仓库所有者、仓库名称和分支。');
    }
    const cleanToken = typeof token === 'string' ? token.trim() : '';
    if (cleanToken && /\s/.test(cleanToken)) throw new Error('PAT 格式包含空白字符。');
    if (cleanToken) {
      await this._tokenStore.write(cleanToken);
      AppEnv.config.set(TOKEN_EPOCH_KEY, crypto.randomBytes(16).toString('hex'));
    }
    this._settings = normalized;
    AppEnv.config.set(SETTINGS_KEY, normalized);
    this._refreshSourceScope(true);
    this.trigger();
    if (this._started) await this.pollNow();
  }

  async clearSavedToken() {
    this._coordinator.invalidateInFlight();
    await this._tokenStore.clear();
    AppEnv.config.set(TOKEN_EPOCH_KEY, crypto.randomBytes(16).toString('hex'));
    this._refreshSourceScope(true);
    this.trigger();
  }

  async exportDiagnosticLog(destinationPath: string) {
    let text = '';
    try {
      text = fs.readFileSync(this._stateStore.logPath(), 'utf8');
    } catch {
      // An empty log is a valid diagnostics export.
    }
    const sanitized = sanitizeSnapshotSyncLogExport(text);
    fs.writeFileSync(destinationPath, sanitized ? `${sanitized}\n` : '', 'utf8');
  }

  start() {
    if (this._started) return;
    // Setting-persistence UI tests use a fake credential and must not send any request to the
    // configured repository, including on restart when the saved test setting is enabled.
    if (process.env.MUSE_WORKBENCH_TEST_DISABLE_SNAPSHOT_AUTOPOLL === '1') return;
    this._started = true;
    this._schedule(0);
  }

  stop() {
    this._started = false;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this._coordinator.invalidateInFlight();
    this._virtualStoreUnsubscribe?.();
    this._virtualStoreUnsubscribe = null;
  }

  async pollNow(manual = false) {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    if (this._run) return this._run;
    this._run = this._coordinator
      .poll(manual)
      .then((status) => {
        this._status = status;
        this.trigger();
        return status;
      })
      .finally(() => {
        this._run = null;
        if (this._started) this._schedule(this._nextDelay());
      });
    return this._run;
  }

  private _nextDelay() {
    const retryAfter = this._status.retryAfterMs;
    if (retryAfter != null) return Math.max(1000, retryAfter);
    return snapshotNextPollDelayMs(this._settings, new Date());
  }

  private _schedule(delayMs: number) {
    if (!this._started) return;
    if (!this._settings.enabled || !this._settings.owner || !this._settings.repository) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      void this.pollNow();
    }, delayMs);
    this._timer.unref?.();
  }
}

export default new MuseSnapshotSyncStore();
