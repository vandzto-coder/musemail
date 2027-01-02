import crypto from 'crypto';
import {
  loadProtocolV1SnapshotFromBuffers,
  protocolV1SnapshotDecision,
  ProtocolV1Snapshot,
} from '../../account-sidebar/lib/muse-protocol-v1';

export const MuseSnapshotFiles = [
  'manifest.json',
  'directories.json',
  'customers.json',
  'projects.json',
  'mail_links.json',
] as const;

export type MuseSnapshotFile = (typeof MuseSnapshotFiles)[number];
export type SnapshotSyncKind =
  | 'unconfigured'
  | 'checking'
  | 'normal'
  | 'offline-cache'
  | 'authentication-required'
  | 'rate-limited'
  | 'snapshot-corrupt'
  | 'sync-error';

export interface SnapshotSyncSettings {
  enabled: boolean;
  owner: string;
  repository: string;
  branch: string;
  workStart: string;
  workEnd: string;
  workDays: number[];
  workIntervalSeconds: number;
  offHoursIntervalSeconds: number;
  timeoutSeconds: number;
}

export interface SnapshotSyncStatus {
  kind: SnapshotSyncKind;
  lastAttemptAt: number | null;
  lastSuccessfulPollAt: number | null;
  snapshotUpdatedAt: string | null;
  mailAnalysisAt: string | null;
  mailCoverageStartAt: string | null;
  mailCoverageEndAt: string | null;
  revision: number | null;
  detailCode: string | null;
  retryAfterMs: number | null;
}

export interface SnapshotMatchSummary {
  exact: number;
  waitingForEmailSync: number;
  longUnmatched: number;
  unmatched: number;
  candidate: number;
  ambiguous: number;
  conflict: number;
}

export interface PersistedSnapshotSyncState {
  scopeKey: string | null;
  revisionScopeKey: string | null;
  acceptedRevision: number | null;
  // ETag returned by the tracked branch endpoint. It is committed only with a complete snapshot.
  acceptedEtag: string | null;
  acceptedCommitSha: string | null;
  acceptedSnapshotDigest: string | null;
  lastAttemptAt: number | null;
  lastSuccessfulPollAt: number | null;
  lastKind: SnapshotSyncKind;
  lastDetailCode: string | null;
}

export interface SnapshotSyncLogEvent {
  at: string;
  result: string;
  code: string;
  revision: number | null;
  listKind?: 'mailbox' | 'virtual' | 'other';
  folderRole?:
    | 'inbox'
    | 'sent'
    | 'archive'
    | 'drafts'
    | 'spam'
    | 'trash'
    | 'snoozed'
    | 'custom'
    | 'none';
  filter?: 'all' | 'unread' | 'attachments';
  count?: number;
  relatedCount?: number;
  renderedCount?: number;
  loaded?: boolean;
  empty?: boolean;
}

export function snapshotDataIsStale(
  snapshotUpdatedAt: string | null,
  now = Date.now(),
  staleAfterMs = 30 * 60 * 1000
) {
  const updatedAt = snapshotUpdatedAt ? Date.parse(snapshotUpdatedAt) : Number.NaN;
  return Number.isFinite(updatedAt) && now - updatedAt > staleAfterMs;
}

export function sanitizeSnapshotSyncLogExport(text: string) {
  const safeEvents: SnapshotSyncLogEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    try {
      const value = JSON.parse(line);
      if (
        typeof value.at === 'string' &&
        typeof value.result === 'string' &&
        typeof value.code === 'string' &&
        (value.revision == null || Number.isSafeInteger(value.revision))
      ) {
        safeEvents.push({
          at: value.at,
          result: value.result,
          code: value.code,
          revision: value.revision ?? null,
          ...(value.listKind === 'mailbox' ||
          value.listKind === 'virtual' ||
          value.listKind === 'other'
            ? { listKind: value.listKind }
            : {}),
          ...(typeof value.folderRole === 'string' &&
          [
            'inbox',
            'sent',
            'archive',
            'drafts',
            'spam',
            'trash',
            'snoozed',
            'custom',
            'none',
          ].includes(value.folderRole)
            ? { folderRole: value.folderRole }
            : {}),
          ...(value.filter === 'all' || value.filter === 'unread' || value.filter === 'attachments'
            ? { filter: value.filter }
            : {}),
          ...(Number.isSafeInteger(value.count) && value.count >= 0 ? { count: value.count } : {}),
          ...(Number.isSafeInteger(value.relatedCount) && value.relatedCount >= 0
            ? { relatedCount: value.relatedCount }
            : {}),
          ...(Number.isSafeInteger(value.renderedCount) && value.renderedCount >= 0
            ? { renderedCount: value.renderedCount }
            : {}),
          ...(typeof value.loaded === 'boolean' ? { loaded: value.loaded } : {}),
          ...(typeof value.empty === 'boolean' ? { empty: value.empty } : {}),
        });
      }
    } catch {
      // Skip malformed local log lines instead of copying arbitrary text into a report.
    }
  }
  return safeEvents.map((event) => JSON.stringify(event)).join('\n');
}

export interface SnapshotApi {
  getHead(
    settings: SnapshotSyncSettings,
    token: string,
    etag?: string | null
  ): Promise<
    { status: 304; etag: string | null } | { status: 200; sha: string; etag: string | null }
  >;
  getContent(
    settings: SnapshotSyncSettings,
    commitSha: string,
    filename: MuseSnapshotFile,
    token: string,
    etag?: string | null
  ): Promise<
    { status: 304; etag: string | null } | { status: 200; etag: string | null; bytes: Buffer }
  >;
}

export interface SnapshotCacheAdapter {
  current(): ProtocolV1Snapshot | null;
  sourceScopeKey?(): string | null;
  accept(
    files: Record<MuseSnapshotFile, Buffer>,
    options?: { sourceScopeKey: string | null; replaceExisting: boolean }
  ): 'accept' | 'same' | 'reject-older' | 'reject-same-revision-different-content';
}

export interface SnapshotSyncStateAdapter {
  load(): PersistedSnapshotSyncState;
  save(state: PersistedSnapshotSyncState): void;
  appendLog(event: SnapshotSyncLogEvent): void;
}

export interface SnapshotTokenAdapter {
  read(): Promise<string | null>;
  write(token: string): Promise<void>;
  clear(): Promise<void>;
  available(): Promise<boolean>;
}

export interface SnapshotSyncDependencies {
  api: SnapshotApi;
  cache: SnapshotCacheAdapter;
  state: SnapshotSyncStateAdapter;
  token: SnapshotTokenAdapter;
  settings: () => SnapshotSyncSettings;
  scopeKey?: () => string | null;
  revisionScopeKey?: () => string | null;
  now?: () => number;
  onStatus?: (status: SnapshotSyncStatus) => void;
}

export class SnapshotSyncFault extends Error {
  constructor(
    readonly code:
      | 'network'
      | 'timeout'
      | 'authentication'
      | 'rate-limit'
      | 'api-not-found'
      | 'corrupt'
      | 'revision-rollback'
      | 'revision-collision'
      | 'unexpected-304'
      | 'storage',
    message: string,
    readonly retryAfterMs: number | null = null
  ) {
    super(message);
    this.name = 'SnapshotSyncFault';
  }
}

function snapshotFaultDetailCode(fault: SnapshotSyncFault) {
  // Fault messages are internal static codes. Keep only that safe code shape in persisted state
  // and diagnostics; never retain arbitrary fetch exception text, which could include request data.
  if (
    (fault.code === 'authentication' || fault.code === 'storage') &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fault.message)
  ) {
    return fault.message;
  }
  if (fault.code !== 'network' && fault.code !== 'timeout') return fault.code;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fault.message) ? fault.message : fault.code;
}

const defaultPersistedState = (): PersistedSnapshotSyncState => ({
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

export function defaultSnapshotSyncSettings(): SnapshotSyncSettings {
  return {
    enabled: false,
    owner: '',
    repository: '',
    branch: 'main',
    workStart: '09:00',
    workEnd: '18:00',
    workDays: [1, 2, 3, 4, 5],
    workIntervalSeconds: 60,
    offHoursIntervalSeconds: 600,
    timeoutSeconds: 20,
  };
}

export function snapshotSyncScopeKey(
  settings: SnapshotSyncSettings,
  mailboxKey: string | null,
  accountId: string | null,
  tokenEpoch: string
) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        owner: settings.owner.toLowerCase(),
        repository: settings.repository.toLowerCase(),
        branch: settings.branch,
        mailboxKey,
        accountId,
        tokenEpoch,
      })
    )
    .digest('hex');
}

/** Stable data-source identity. Credential rotation changes ETag validity, not this revision
 * boundary, so a new PAT cannot make an older snapshot appear acceptable for the same source. */
export function snapshotSyncRevisionScopeKey(
  settings: SnapshotSyncSettings,
  mailboxKey: string | null,
  accountId: string | null
) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        owner: settings.owner.toLowerCase(),
        repository: settings.repository.toLowerCase(),
        branch: settings.branch,
        mailboxKey,
        accountId,
      })
    )
    .digest('hex');
}

export function normalizeSnapshotSyncSettings(value: unknown): SnapshotSyncSettings {
  const defaults = defaultSnapshotSyncSettings();
  const settings =
    value && typeof value === 'object' ? (value as Partial<SnapshotSyncSettings>) : {};
  const clamp = (input: unknown, fallback: number, minimum: number, maximum: number) => {
    const number = Number(input);
    return Number.isFinite(number)
      ? Math.max(minimum, Math.min(maximum, Math.round(number)))
      : fallback;
  };
  const time = (input: unknown, fallback: string) =>
    typeof input === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input) ? input : fallback;
  const workDays = Array.isArray(settings.workDays)
    ? [...new Set(settings.workDays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
    : defaults.workDays;
  return {
    enabled: settings.enabled === true,
    owner: typeof settings.owner === 'string' ? settings.owner.trim() : '',
    repository: typeof settings.repository === 'string' ? settings.repository.trim() : '',
    branch:
      typeof settings.branch === 'string' && settings.branch.trim()
        ? settings.branch.trim()
        : 'main',
    workStart: time(settings.workStart, defaults.workStart),
    workEnd: time(settings.workEnd, defaults.workEnd),
    workDays,
    workIntervalSeconds: clamp(
      settings.workIntervalSeconds,
      defaults.workIntervalSeconds,
      15,
      3600
    ),
    offHoursIntervalSeconds: clamp(
      settings.offHoursIntervalSeconds,
      defaults.offHoursIntervalSeconds,
      60,
      7200
    ),
    timeoutSeconds: clamp(settings.timeoutSeconds, defaults.timeoutSeconds, 5, 120),
  };
}

export function snapshotPollIntervalMs(settings: SnapshotSyncSettings, date: Date): number {
  const [startHour, startMinute] = settings.workStart.split(':').map(Number);
  const [endHour, endMinute] = settings.workEnd.split(':').map(Number);
  const nowMinute = date.getHours() * 60 + date.getMinutes();
  const startMinuteOfDay = startHour * 60 + startMinute;
  const endMinuteOfDay = endHour * 60 + endMinute;
  const inHours =
    startMinuteOfDay <= endMinuteOfDay
      ? nowMinute >= startMinuteOfDay && nowMinute < endMinuteOfDay
      : nowMinute >= startMinuteOfDay || nowMinute < endMinuteOfDay;
  const isWorkDay = settings.workDays.includes(date.getDay());
  return (
    (isWorkDay && inHours ? settings.workIntervalSeconds : settings.offHoursIntervalSeconds) * 1000
  );
}

function isSnapshotWorkTime(settings: SnapshotSyncSettings, date: Date) {
  const [startHour, startMinute] = settings.workStart.split(':').map(Number);
  const [endHour, endMinute] = settings.workEnd.split(':').map(Number);
  const nowMinute = date.getHours() * 60 + date.getMinutes();
  const startMinuteOfDay = startHour * 60 + startMinute;
  const endMinuteOfDay = endHour * 60 + endMinute;
  const inHours =
    startMinuteOfDay <= endMinuteOfDay
      ? nowMinute >= startMinuteOfDay && nowMinute < endMinuteOfDay
      : nowMinute >= startMinuteOfDay || nowMinute < endMinuteOfDay;
  return settings.workDays.includes(date.getDay()) && inHours;
}

export function snapshotNextPollDelayMs(settings: SnapshotSyncSettings, date: Date) {
  const intervalMs = snapshotPollIntervalMs(settings, date);
  if (isSnapshotWorkTime(settings, date)) return intervalMs;

  const [startHour, startMinute] = settings.workStart.split(':').map(Number);
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + offset,
      startHour,
      startMinute,
      0,
      0
    );
    if (candidate <= date || !settings.workDays.includes(candidate.getDay())) continue;
    return Math.max(0, Math.min(intervalMs, candidate.getTime() - date.getTime()));
  }
  return intervalMs;
}

export function summarizeSnapshotMatches(
  snapshot: ProtocolV1Snapshot | null,
  matches: Array<{ mail_key: string; status: string }>,
  mailSyncing: boolean,
  now = Date.now(),
  longUnmatchedAfterMs = 7 * 24 * 60 * 60 * 1000
): SnapshotMatchSummary | null {
  if (!snapshot) return null;
  const byMailKey = new Map(matches.map((match) => [match.mail_key, match.status]));
  const summary: SnapshotMatchSummary = {
    exact: 0,
    waitingForEmailSync: 0,
    longUnmatched: 0,
    unmatched: 0,
    candidate: 0,
    ambiguous: 0,
    conflict: 0,
  };
  for (const link of snapshot.mail_links) {
    const status = byMailKey.get(link.mail_key);
    if (status == null) {
      summary.waitingForEmailSync += 1;
      continue;
    }
    if (status === 'exact') summary.exact += 1;
    else if (status === 'candidate') summary.candidate += 1;
    else if (status === 'ambiguous') summary.ambiguous += 1;
    else if (status === 'conflict') summary.conflict += 1;
    else if (mailSyncing) summary.waitingForEmailSync += 1;
    else {
      const sentAt = link.date_utc ? Date.parse(link.date_utc) : Number.NaN;
      if (Number.isFinite(sentAt) && now - sentAt >= longUnmatchedAfterMs) {
        summary.longUnmatched += 1;
      } else {
        summary.unmatched += 1;
      }
    }
  }
  return summary;
}

function statusFromPersisted(
  persisted: PersistedSnapshotSyncState,
  snapshot: ProtocolV1Snapshot | null
): SnapshotSyncStatus {
  return {
    kind:
      persisted.lastAttemptAt != null && persisted.lastKind !== 'unconfigured'
        ? persisted.lastKind
        : snapshot
          ? 'offline-cache'
          : 'unconfigured',
    lastAttemptAt: persisted.lastAttemptAt,
    lastSuccessfulPollAt: persisted.lastSuccessfulPollAt,
    snapshotUpdatedAt: snapshot?.manifest.updated_at || null,
    // Protocol v1 does not carry a separate mail-analysis timestamp.
    mailAnalysisAt: null,
    mailCoverageStartAt: snapshot ? snapshotMailCoverage(snapshot).start : null,
    mailCoverageEndAt: snapshot ? snapshotMailCoverage(snapshot).end : null,
    revision: snapshot?.manifest.revision ?? null,
    detailCode: persisted.lastDetailCode,
    retryAfterMs: null,
  };
}

function snapshotMailCoverage(snapshot: ProtocolV1Snapshot) {
  const dates = snapshot.mail_links
    .map((link) => (link.date_utc ? Date.parse(link.date_utc) : Number.NaN))
    .filter(Number.isFinite)
    .sort((left, right) => left - right);
  return {
    start: dates.length ? new Date(dates[0]).toISOString() : null,
    end: dates.length ? new Date(dates[dates.length - 1]).toISOString() : null,
  };
}

function manifestRevision(bytes: Buffer) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new SnapshotSyncFault('corrupt', 'invalid-manifest-json');
  }
  const revision = (parsed as { revision?: unknown } | null)?.revision;
  if (!Number.isSafeInteger(revision) || (revision as number) < 1) {
    throw new SnapshotSyncFault('corrupt', 'invalid-manifest-revision');
  }
  return revision as number;
}

function manifestDigest(bytes: Buffer) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export class MuseSnapshotSyncCoordinator {
  private _persisted: PersistedSnapshotSyncState;
  private _status: SnapshotSyncStatus;
  private _inFlight: Promise<SnapshotSyncStatus> | null = null;
  private _inFlightGeneration: number | null = null;
  private _runGeneration = 0;
  private _now: () => number;

  constructor(private readonly dependencies: SnapshotSyncDependencies) {
    this._now = dependencies.now || Date.now;
    try {
      this._persisted = { ...defaultPersistedState(), ...dependencies.state.load() };
    } catch {
      this._persisted = defaultPersistedState();
    }
    const scopeKey = dependencies.scopeKey?.() ?? 'default';
    const revisionScopeKey = dependencies.revisionScopeKey?.() ?? scopeKey;
    const scopeMatches = this._persisted.scopeKey === scopeKey;
    if (!scopeMatches || this._persisted.revisionScopeKey !== revisionScopeKey) {
      this._persisted = {
        ...defaultPersistedState(),
        scopeKey,
        revisionScopeKey,
      };
    }
    const current = dependencies.cache.current();
    const currentScope = dependencies.cache.sourceScopeKey?.() ?? null;
    const cached = currentScope == null || currentScope === scopeKey ? current : null;
    this._status = statusFromPersisted(this._persisted, cached);
  }

  refreshScope() {
    this.invalidateInFlight();
    const scopeKey = this.dependencies.scopeKey?.() ?? 'default';
    const revisionScopeKey = this.dependencies.revisionScopeKey?.() ?? scopeKey;
    const sameRevisionSource = this._persisted.revisionScopeKey === revisionScopeKey;
    if (this._persisted.scopeKey !== scopeKey || !sameRevisionSource) {
      this._persisted = {
        ...defaultPersistedState(),
        scopeKey,
        revisionScopeKey,
        ...(sameRevisionSource
          ? {
              acceptedRevision: this._persisted.acceptedRevision,
              acceptedSnapshotDigest: this._persisted.acceptedSnapshotDigest,
            }
          : {}),
      };
      try {
        this.dependencies.state.save(this._persisted);
      } catch {
        // The in-memory scope change still invalidates the old ETag if disk persistence fails.
      }
    }
    const current = this.dependencies.cache.current();
    const currentScope = this.dependencies.cache.sourceScopeKey?.() ?? null;
    const cached = currentScope == null || currentScope === scopeKey ? current : null;
    const status = statusFromPersisted(this._persisted, cached);
    const settings = normalizeSnapshotSyncSettings(this.dependencies.settings());
    this._setStatus(
      !settings.enabled || !settings.owner || !settings.repository || !settings.branch
        ? { ...status, kind: 'unconfigured', detailCode: 'setup-required', retryAfterMs: null }
        : status
    );
  }

  invalidateInFlight() {
    this._runGeneration += 1;
    if (this._status?.kind === 'checking') {
      const scopeKey = this.dependencies.scopeKey?.() ?? 'default';
      const current = this.dependencies.cache.current();
      const currentScope = this.dependencies.cache.sourceScopeKey?.() ?? null;
      const cached = currentScope == null || currentScope === scopeKey ? current : null;
      this._setStatus(statusFromPersisted(this._persisted, cached));
    }
  }

  status() {
    return { ...this._status };
  }

  poll(manual = false) {
    const generation = this._runGeneration;
    if (this._inFlight && this._inFlightGeneration === generation) return this._inFlight;
    const run = this._poll(generation, manual).finally(() => {
      if (this._inFlight === run) {
        this._inFlight = null;
        this._inFlightGeneration = null;
      }
    });
    this._inFlight = run;
    this._inFlightGeneration = generation;
    return run;
  }

  private _setStatus(status: SnapshotSyncStatus) {
    this._status = status;
    this.dependencies.onStatus?.(this.status());
  }

  private _log(result: string, code: string, revision: number | null) {
    this.dependencies.state.appendLog({
      at: new Date(this._now()).toISOString(),
      result,
      code,
      revision,
    });
  }

  private _saveState(next: Partial<PersistedSnapshotSyncState>) {
    const updated = { ...this._persisted, ...next };
    try {
      this.dependencies.state.save(updated);
      this._persisted = updated;
    } catch {
      throw new SnapshotSyncFault('storage', 'sync-state-write-failed');
    }
  }

  private async _poll(generation: number, manual = false): Promise<SnapshotSyncStatus> {
    const startedAt = this._now();
    const settings = normalizeSnapshotSyncSettings(this.dependencies.settings());
    const scopeKey = this.dependencies.scopeKey?.() ?? 'default';
    const revisionScopeKey = this.dependencies.revisionScopeKey?.() ?? scopeKey;
    const scopeMatches = this._persisted.scopeKey === scopeKey;
    const revisionScopeMatches = this._persisted.revisionScopeKey === revisionScopeKey;
    if (!scopeMatches || !revisionScopeMatches) {
      const preserveRevision = revisionScopeMatches;
      this._persisted = {
        ...defaultPersistedState(),
        scopeKey,
        revisionScopeKey,
        ...(preserveRevision
          ? {
              acceptedRevision: this._persisted.acceptedRevision,
              acceptedSnapshotDigest: this._persisted.acceptedSnapshotDigest,
            }
          : {}),
      };
    }
    const physicalCache = this.dependencies.cache.current();
    const physicalCacheScope = this.dependencies.cache.sourceScopeKey?.() ?? null;
    const remoteSourceConfigured = Boolean(
      (settings.enabled || manual) && settings.owner && settings.repository && settings.branch
    );
    const cacheScopeMatches =
      !remoteSourceConfigured || (physicalCache != null && physicalCacheScope === scopeKey);
    const cacheScopeMismatch =
      remoteSourceConfigured && physicalCache != null && !cacheScopeMatches;
    const cached = cacheScopeMatches ? physicalCache : null;
    if (
      (!settings.enabled && !manual) ||
      !settings.owner ||
      !settings.repository ||
      !settings.branch
    ) {
      const status: SnapshotSyncStatus = {
        kind: 'unconfigured',
        lastAttemptAt: this._persisted.lastAttemptAt,
        lastSuccessfulPollAt: this._persisted.lastSuccessfulPollAt,
        snapshotUpdatedAt: cached?.manifest.updated_at || null,
        mailAnalysisAt: null,
        mailCoverageStartAt: cached ? snapshotMailCoverage(cached).start : null,
        mailCoverageEndAt: cached ? snapshotMailCoverage(cached).end : null,
        revision: cached?.manifest.revision ?? null,
        detailCode: 'setup-required',
        retryAfterMs: null,
      };
      if (generation === this._runGeneration) this._setStatus(status);
      return status;
    }

    this._setStatus({
      ...statusFromPersisted(this._persisted, cached),
      kind: 'checking',
      lastAttemptAt: startedAt,
      detailCode: null,
    });
    try {
      const token = await this.dependencies.token.read();
      if (generation !== this._runGeneration) return this.status();
      if (!token) throw new SnapshotSyncFault('authentication', 'read-token-missing');
      const hasCommittedCache = Boolean(
        scopeMatches &&
        cached &&
        this._persisted.acceptedCommitSha &&
        this._persisted.acceptedSnapshotDigest === cached.snapshotDigest
      );
      const headResult = await this.dependencies.api.getHead(
        settings,
        token,
        hasCommittedCache ? this._persisted.acceptedEtag : null
      );
      if (generation !== this._runGeneration) return this.status();
      if (headResult.status === 304) {
        if (!hasCommittedCache || !cached) {
          throw new SnapshotSyncFault('unexpected-304', 'not-modified-without-matching-cache');
        }
        const completedAt = this._now();
        this._saveState({
          lastAttemptAt: startedAt,
          lastSuccessfulPollAt: completedAt,
          lastKind: 'normal',
          lastDetailCode: null,
          scopeKey,
          revisionScopeKey,
          acceptedRevision: cached.manifest.revision,
          acceptedEtag: headResult.etag || this._persisted.acceptedEtag,
          acceptedCommitSha: this._persisted.acceptedCommitSha,
          acceptedSnapshotDigest: cached.snapshotDigest,
        });
        this._log('not-modified', 'http-304-branch', cached.manifest.revision);
        const status = statusFromPersisted(this._persisted, cached);
        this._setStatus({ ...status, kind: 'normal', lastAttemptAt: startedAt });
        return this.status();
      }
      const headSha = headResult.sha;
      const hasConsistentCache = Boolean(
        scopeMatches &&
        cached &&
        this._persisted.acceptedCommitSha === headSha &&
        this._persisted.acceptedSnapshotDigest === cached.snapshotDigest
      );
      if (hasConsistentCache && cached) {
        const completedAt = this._now();
        this._saveState({
          scopeKey,
          revisionScopeKey,
          acceptedRevision: cached.manifest.revision,
          acceptedEtag: headResult.etag,
          acceptedCommitSha: headSha,
          acceptedSnapshotDigest: cached.snapshotDigest,
          lastAttemptAt: startedAt,
          lastSuccessfulPollAt: completedAt,
          lastKind: 'normal',
          lastDetailCode: null,
        });
        this._log('snapshot-unchanged', 'branch-sha-unchanged', cached.manifest.revision);
        const status = statusFromPersisted(this._persisted, cached);
        this._setStatus({ ...status, kind: 'normal', lastAttemptAt: startedAt });
        return this.status();
      }
      const manifestResult = await this.dependencies.api.getContent(
        settings,
        headSha,
        'manifest.json',
        token,
        null
      );
      if (generation !== this._runGeneration) return this.status();

      if (manifestResult.status === 304) {
        throw new SnapshotSyncFault('unexpected-304', 'unexpected-304-for-unconditioned-manifest');
      }

      const buffers = {} as Record<MuseSnapshotFile, Buffer>;
      buffers['manifest.json'] = manifestResult.bytes;
      const incomingRevision = manifestRevision(manifestResult.bytes);
      if (
        revisionScopeMatches &&
        this._persisted.acceptedRevision != null &&
        incomingRevision < this._persisted.acceptedRevision
      ) {
        throw new SnapshotSyncFault('revision-rollback', 'revision-not-monotonic');
      }
      if (cached && incomingRevision < cached.manifest.revision) {
        throw new SnapshotSyncFault('revision-rollback', 'revision-not-monotonic');
      }
      if (cached && incomingRevision === cached.manifest.revision) {
        if (manifestDigest(manifestResult.bytes) !== cached.manifestDigest) {
          throw new SnapshotSyncFault('revision-collision', 'same-revision-manifest-changed');
        }
        // A manifest is sufficient to reuse the cached payload only at the exact same commit.
        // If the branch moved, its payload files must be reread and checked against this manifest;
        // otherwise a publisher could change a payload without updating the manifest and have the
        // client incorrectly accept a same-revision snapshot based on stale local bytes.
        if (hasConsistentCache) {
          const completedAt = this._now();
          this._saveState({
            scopeKey,
            revisionScopeKey,
            acceptedRevision: cached.manifest.revision,
            acceptedEtag: headResult.etag,
            acceptedCommitSha: headSha,
            acceptedSnapshotDigest: cached.snapshotDigest,
            lastAttemptAt: startedAt,
            lastSuccessfulPollAt: completedAt,
            lastKind: 'normal',
            lastDetailCode: null,
          });
          this._log('snapshot-unchanged', 'http-200-same-manifest', cached.manifest.revision);
          const status = statusFromPersisted(this._persisted, cached);
          this._setStatus({ ...status, kind: 'normal', lastAttemptAt: startedAt });
          return this.status();
        }
      }
      const otherFiles = MuseSnapshotFiles.filter(
        (filename): filename is Exclude<MuseSnapshotFile, 'manifest.json'> =>
          filename !== 'manifest.json'
      );
      const fileResults = await Promise.all(
        otherFiles.map(async (filename) => ({
          filename,
          result: await this.dependencies.api.getContent(settings, headSha, filename, token),
        }))
      );
      if (generation !== this._runGeneration) return this.status();
      for (const { filename, result } of fileResults) {
        if (result.status !== 200)
          throw new SnapshotSyncFault('corrupt', 'snapshot-file-not-modified');
        buffers[filename] = result.bytes;
      }

      let next: ProtocolV1Snapshot;
      try {
        next = loadProtocolV1SnapshotFromBuffers(buffers);
      } catch {
        throw new SnapshotSyncFault('corrupt', 'snapshot-validation-failed');
      }
      const decision = protocolV1SnapshotDecision(cached, next);
      if (
        revisionScopeMatches &&
        this._persisted.acceptedRevision != null &&
        next.manifest.revision < this._persisted.acceptedRevision
      ) {
        throw new SnapshotSyncFault('revision-rollback', 'revision-not-monotonic');
      }
      if (
        revisionScopeMatches &&
        this._persisted.acceptedRevision === next.manifest.revision &&
        this._persisted.acceptedSnapshotDigest &&
        this._persisted.acceptedSnapshotDigest !== next.snapshotDigest
      ) {
        throw new SnapshotSyncFault('revision-collision', 'same-revision-content-changed');
      }
      if (decision === 'reject-older') {
        throw new SnapshotSyncFault('revision-rollback', 'revision-not-monotonic');
      }
      if (decision === 'reject-same-revision-different-content') {
        throw new SnapshotSyncFault('revision-collision', 'same-revision-content-changed');
      }

      let accepted: ReturnType<SnapshotCacheAdapter['accept']>;
      try {
        if (generation !== this._runGeneration) return this.status();
        accepted = this.dependencies.cache.accept(buffers, {
          sourceScopeKey: scopeKey,
          replaceExisting: cacheScopeMismatch,
        });
      } catch (error) {
        const stageCode = (error as { stageCode?: unknown } | null)?.stageCode;
        const safeStageCode =
          typeof stageCode === 'string' &&
          /^snapshot-cache-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(stageCode)
            ? stageCode
            : 'snapshot-commit-failed';
        throw new SnapshotSyncFault('storage', safeStageCode);
      }
      if (accepted !== decision)
        throw new SnapshotSyncFault('storage', 'snapshot-commit-state-mismatch');
      const completedAt = this._now();
      // Snapshot bytes are durably accepted first. An interrupted state write leaves the old
      // ETag, forcing a safe 200 retry rather than a 304 with missing local data.
      this._saveState({
        scopeKey,
        revisionScopeKey,
        acceptedRevision: next.manifest.revision,
        acceptedEtag: headResult.etag,
        acceptedCommitSha: headSha,
        acceptedSnapshotDigest: next.snapshotDigest,
        lastAttemptAt: startedAt,
        lastSuccessfulPollAt: completedAt,
        lastKind: 'normal',
        lastDetailCode: null,
      });
      this._log(
        decision === 'accept' ? 'snapshot-accepted' : 'snapshot-unchanged',
        'http-200',
        next.manifest.revision
      );
      const status = statusFromPersisted(this._persisted, this.dependencies.cache.current());
      this._setStatus({ ...status, kind: 'normal', lastAttemptAt: startedAt });
      return this.status();
    } catch (error) {
      if (generation !== this._runGeneration) return this.status();
      const fault =
        error instanceof SnapshotSyncFault
          ? error
          : new SnapshotSyncFault('network', 'request-failed');
      const physical = this.dependencies.cache.current();
      const physicalScope = this.dependencies.cache.sourceScopeKey?.() ?? null;
      const current = physicalScope == null || physicalScope === scopeKey ? physical : null;
      const kind: SnapshotSyncKind =
        fault.code === 'authentication'
          ? 'authentication-required'
          : fault.code === 'rate-limit'
            ? 'rate-limited'
            : fault.code === 'corrupt' || fault.code === 'unexpected-304'
              ? 'snapshot-corrupt'
              : (fault.code === 'network' || fault.code === 'timeout') && current
                ? 'offline-cache'
                : 'sync-error';
      const detailCode = snapshotFaultDetailCode(fault);
      try {
        this._saveState({
          scopeKey,
          lastAttemptAt: startedAt,
          lastKind: kind,
          lastDetailCode: detailCode,
        });
      } catch {
        // An unavailable config store must never affect the accepted snapshot or email sync.
      }
      this._log('failed', detailCode, current?.manifest.revision ?? null);
      const status: SnapshotSyncStatus = {
        kind,
        lastAttemptAt: startedAt,
        lastSuccessfulPollAt: this._persisted.lastSuccessfulPollAt,
        snapshotUpdatedAt: current?.manifest.updated_at || null,
        mailAnalysisAt: null,
        mailCoverageStartAt: current ? snapshotMailCoverage(current).start : null,
        mailCoverageEndAt: current ? snapshotMailCoverage(current).end : null,
        revision: current?.manifest.revision ?? null,
        detailCode,
        retryAfterMs: fault.retryAfterMs,
      };
      this._setStatus(status);
      return status;
    }
  }
}
