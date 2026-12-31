import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  loadProtocolV1SnapshotFromBuffers,
  protocolV1SnapshotDecision,
  ProtocolV1Snapshot,
} from '../../account-sidebar/lib/muse-protocol-v1';
import {
  createElectronMainGitHubFetcher,
  GitHubSnapshotClient,
} from '../lib/github-snapshot-client';
import KeyManager, { secureStorage } from '../../../src/key-manager';
import {
  decryptStoredCredentialText,
  encryptCredentialMapUpdate,
  storedCredentialBuffer,
} from '../../../src/browser/muse-snapshot-github-fetch-ipc';
import {
  defaultSnapshotSyncSettings,
  MuseSnapshotFiles,
  MuseSnapshotFile,
  MuseSnapshotSyncCoordinator,
  normalizeSnapshotSyncSettings,
  PersistedSnapshotSyncState,
  SnapshotApi,
  SnapshotCacheAdapter,
  SnapshotSyncFault,
  SnapshotSyncLogEvent,
  SnapshotSyncSettings,
  SnapshotSyncStateAdapter,
  SnapshotSyncStatus,
  SnapshotTokenAdapter,
  snapshotNextPollDelayMs,
  snapshotPollIntervalMs,
  snapshotSyncRevisionScopeKey,
  summarizeSnapshotMatches,
  snapshotSyncScopeKey,
  snapshotDataIsStale,
  sanitizeSnapshotSyncLogExport,
} from '../lib/snapshot-sync';

const settings: SnapshotSyncSettings = {
  ...defaultSnapshotSyncSettings(),
  enabled: true,
  owner: 'synthetic-owner',
  repository: 'synthetic-private-repo',
  branch: 'main',
};
const commitA = 'a'.repeat(40);
const commitB = 'b'.repeat(40);
const fakeToken = 'synthetic-token-never-persisted';
const patKey = 'muse-workbench-github-read-only-pat';

describe('Electron main-process GitHub fetch adapter', () => {
  it('reads encrypted credentials persisted as Electron Buffer JSON', () => {
    const encrypted = Buffer.from('synthetic-encrypted-credential-blob', 'utf8');
    const stored = JSON.parse(JSON.stringify(encrypted));
    const restored = storedCredentialBuffer(stored);
    expect(restored?.equals(encrypted)).toBe(true);
    expect(storedCredentialBuffer({ type: 'Buffer', data: [1, 256] })).toBe(null);
  });

  it('uses Mailspring legacy credential decryption when async decrypt rejects', async () => {
    const decrypt = jasmine.createSpyObj('credentialDecryptor', [
      'decryptStringAsync',
      'decryptString',
    ]);
    decrypt.decryptStringAsync.andReturn(Promise.reject(new Error('legacy credential')));
    decrypt.decryptString.andReturn('{"muse-workbench-github-read-only-pat":"synthetic"}');
    const result = await decryptStoredCredentialText(Buffer.from('synthetic-ciphertext'), decrypt);
    expect(result).toContain('synthetic');
    expect(decrypt.decryptString).toHaveBeenCalled();
  });

  it('writes PATs as the same encrypted credential map format as KeyManager', async () => {
    const storage = {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (text: string) => Buffer.from(text, 'utf8'),
      decryptStringAsync: async (buffer: Buffer) => ({ result: buffer.toString('utf8') }),
      decryptString: (buffer: Buffer) => buffer.toString('utf8'),
    };
    const encrypted = await encryptCredentialMapUpdate(null, patKey, 'synthetic-pat-only', storage);
    const map = JSON.parse(await decryptStoredCredentialText(encrypted, storage));
    expect(Buffer.isBuffer(encrypted)).toBe(true);
    expect(map[patKey]).toBe('synthetic-pat-only');
  });

  it('sends only the API URL and ETag over IPC, never the Authorization header', async () => {
    const ipcRenderer = require('electron').ipcRenderer;
    const invoke = spyOn(ipcRenderer, 'invoke').andReturn(
      Promise.resolve({
        status: 200,
        headers: { etag: '"commit-etag"' },
        body: '{"sha":"' + 'a'.repeat(40) + '"}',
      })
    );
    const fetcher = createElectronMainGitHubFetcher();
    const url = 'https://api.github.com/repos/synthetic-owner/synthetic-private-repo/commits/main';
    const response = await fetcher(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${fakeToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'If-None-Match': '"commit-etag"',
      },
    });
    const payload = invoke.calls[0].args[1];
    expect(invoke.calls[0].args[0]).toBe('muse-workbench:snapshot-github-fetch');
    expect(payload).toEqual({ url, etag: '"commit-etag"' });
    expect(JSON.stringify(payload)).not.toContain(fakeToken);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sha: 'a'.repeat(40) });
  });

  it('preserves safe proxy network error codes for the production stage diagnostic', async () => {
    const ipcRenderer = require('electron').ipcRenderer;
    spyOn(ipcRenderer, 'invoke').andReturn(
      Promise.resolve({ error: 'network-request-failed', errorCode: 'ERR_PROXY_CONNECTION_FAILED' })
    );
    const fetcher = createElectronMainGitHubFetcher();
    try {
      await fetcher(
        'https://api.github.com/repos/synthetic-owner/synthetic-private-repo/commits/main',
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${fakeToken}` },
        }
      );
      throw new Error('Expected the fetch adapter to reject.');
    } catch (error) {
      expect((error as any).code).toBe('ERR_PROXY_CONNECTION_FAILED');
    }
  });
});

function fixtureFiles(): Record<MuseSnapshotFile, Buffer> {
  const root = path.join(
    AppEnv.getLoadSettings().resourcePath,
    'internal_packages',
    'account-sidebar',
    'fixtures',
    'protocol-v1'
  );
  return Object.fromEntries(
    MuseSnapshotFiles.map((filename) => [filename, fs.readFileSync(path.join(root, filename))])
  ) as Record<MuseSnapshotFile, Buffer>;
}

function withManifest(
  source: Record<MuseSnapshotFile, Buffer>,
  update: (manifest: Record<string, any>) => void
): Record<MuseSnapshotFile, Buffer> {
  const next = { ...source };
  const manifest = JSON.parse(source['manifest.json'].toString('utf8'));
  update(manifest);
  next['manifest.json'] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return next;
}

function gitBlobSha(bytes: Buffer) {
  return crypto
    .createHash('sha1')
    .update(Buffer.from(`blob ${bytes.byteLength}\0`, 'utf8'))
    .update(bytes)
    .digest('hex');
}

function cacheAdapter(initial: ProtocolV1Snapshot | null = null) {
  let current = initial;
  let sourceScopeKey: string | null = null;
  const cache: SnapshotCacheAdapter & {
    get(): ProtocolV1Snapshot | null;
    getSourceScope(): string | null;
  } = {
    current: () => current,
    sourceScopeKey: () => sourceScopeKey,
    get: () => current,
    getSourceScope: () => sourceScopeKey,
    accept: (buffers, options) => {
      const next = loadProtocolV1SnapshotFromBuffers(buffers);
      const decision = options?.replaceExisting
        ? 'accept'
        : protocolV1SnapshotDecision(current, next);
      if (decision === 'accept' || decision === 'same') current = next;
      if (decision === 'accept' || decision === 'same') {
        sourceScopeKey = options?.sourceScopeKey ?? sourceScopeKey;
      }
      return decision;
    },
  };
  return cache;
}

function stateAdapter(initial?: Partial<PersistedSnapshotSyncState>) {
  let value: PersistedSnapshotSyncState = {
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
    ...initial,
  };
  const logs: SnapshotSyncLogEvent[] = [];
  const state: SnapshotSyncStateAdapter & {
    get(): PersistedSnapshotSyncState;
    logs: SnapshotSyncLogEvent[];
    saveCalls: number;
  } = {
    load: () => ({ ...value }),
    save: (next) => {
      value = { ...next };
      state.saveCalls += 1;
    },
    appendLog: (event) => logs.push(event),
    get: () => ({ ...value }),
    logs,
    saveCalls: 0,
  };
  return state;
}

function tokenAdapter(value: string | null = fakeToken): SnapshotTokenAdapter {
  return {
    read: async () => value,
    write: async () => undefined,
    clear: async () => undefined,
    available: async () => true,
  };
}

class FixtureSnapshotApi implements SnapshotApi {
  files = fixtureFiles();
  head = commitA;
  get headEtag() {
    return `"synthetic-branch-${this.head}"`;
  }
  manifestEtag = '"synthetic-manifest-v1"';
  fault: SnapshotSyncFault | null = null;
  requests: { filename: MuseSnapshotFile; commitSha: string; etag: string | null }[] = [];
  headEtags: (string | null)[] = [];
  headCalls = 0;
  sequence: string[] = [];

  async getHead(_settings: SnapshotSyncSettings, _token: string, etag: string | null = null) {
    this.headCalls += 1;
    this.headEtags.push(etag);
    this.sequence.push(`GET branch SHA${etag ? ' If-None-Match' : ''}`);
    if (this.fault) throw this.fault;
    if (etag === this.headEtag) return { status: 304 as const, etag: this.headEtag };
    return { status: 200 as const, sha: this.head, etag: this.headEtag };
  }

  async getContent(
    _settings: SnapshotSyncSettings,
    commitSha: string,
    filename: MuseSnapshotFile,
    _token: string,
    etag: string | null = null
  ): Promise<Awaited<ReturnType<SnapshotApi['getContent']>>> {
    this.requests.push({ filename, commitSha, etag });
    this.sequence.push(`GET ${filename} @ ${commitSha}${etag ? ' If-None-Match' : ''}`);
    if (this.fault) throw this.fault;
    return {
      status: 200 as const,
      etag: filename === 'manifest.json' ? this.manifestEtag : null,
      bytes: this.files[filename],
    };
  }
}

function makeCoordinator(options?: {
  api?: FixtureSnapshotApi;
  cache?: ReturnType<typeof cacheAdapter>;
  state?: ReturnType<typeof stateAdapter>;
  token?: SnapshotTokenAdapter;
  scopeKey?: () => string | null;
  revisionScopeKey?: () => string | null;
  settingsProvider?: () => SnapshotSyncSettings;
  initial?: ProtocolV1Snapshot | null;
}) {
  const api = options?.api || new FixtureSnapshotApi();
  const cache = options?.cache || cacheAdapter(options?.initial || null);
  const state = options?.state || stateAdapter();
  const coordinator = new MuseSnapshotSyncCoordinator({
    api,
    cache,
    state,
    token: options?.token || tokenAdapter(),
    settings: options?.settingsProvider || (() => settings),
    scopeKey: options?.scopeKey || (() => 'test-scope'),
    revisionScopeKey: options?.revisionScopeKey,
    now: () => 1_800_000_000_000,
  });
  return { api, cache, state, coordinator };
}

function localFetch(url: string, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const request = http.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: init.method,
        headers: init.headers as Record<string, string>,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('end', () => {
          const headers = new Headers();
          Object.entries(response.headers).forEach(([key, value]) => {
            if (Array.isArray(value)) value.forEach((item) => headers.append(key, item));
            else if (value != null) headers.set(key, String(value));
          });
          const status = response.statusCode || 500;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            headers,
            text: async () => Buffer.concat(chunks).toString('utf8'),
          } as Response);
        });
      }
    );
    const signal = init.signal;
    if (signal) {
      if (signal.aborted) request.destroy(new Error('aborted'));
      signal.addEventListener('abort', () => request.destroy(new Error('aborted')), { once: true });
    }
    request.on('error', reject);
    request.end();
  });
}

describe('Muse snapshot synchronization', () => {
  it('stores the PAT through Electron safeStorage without persisting plaintext in app config', async () => {
    if (!(await secureStorage.isAvailable())) {
      throw new Error('Electron safeStorage is unavailable in the isolated test environment.');
    }
    let encryptedCredential: unknown = null;
    spyOn(AppEnv.config, 'get').andCallFake((key: string) =>
      key === 'credentials' ? encryptedCredential : undefined
    );
    spyOn(AppEnv.config, 'set').andCallFake((key: string, value: string | Buffer) => {
      if (key === 'credentials') encryptedCredential = JSON.parse(JSON.stringify(value));
    });
    (KeyManager as any)._fatalErrorReported = false;
    await KeyManager.replacePassword(patKey, fakeToken);
    expect(encryptedCredential).not.toBe(null);
    expect(String(encryptedCredential)).not.toContain(fakeToken);
    expect((encryptedCredential as any).type).toBe('Buffer');
    expect(await KeyManager.getPassword(patKey)).toBe(fakeToken);
    await KeyManager.deletePassword(patKey);
    expect(await KeyManager.getPassword(patKey)).toBe(undefined);
  });

  it('uses 60-second work and 10-minute off-hours defaults, clamped by configuration', () => {
    const normalized = normalizeSnapshotSyncSettings({
      ...defaultSnapshotSyncSettings(),
      workIntervalSeconds: 1,
      offHoursIntervalSeconds: 100_000,
    });
    expect(defaultSnapshotSyncSettings().workIntervalSeconds).toBe(60);
    expect(defaultSnapshotSyncSettings().offHoursIntervalSeconds).toBe(600);
    expect(
      snapshotPollIntervalMs(defaultSnapshotSyncSettings(), new Date(2026, 11, 28, 10, 0, 0))
    ).toBe(60_000);
    expect(
      snapshotPollIntervalMs(defaultSnapshotSyncSettings(), new Date(2026, 11, 28, 20, 0, 0))
    ).toBe(600_000);
    expect(normalized.workIntervalSeconds).toBe(15);
    expect(normalized.offHoursIntervalSeconds).toBe(7200);
  });

  it('caps an off-hours timer at the next work-start boundary', () => {
    const defaults = defaultSnapshotSyncSettings();
    expect(snapshotNextPollDelayMs(defaults, new Date(2026, 11, 28, 8, 59, 0))).toBe(60_000);
    expect(snapshotNextPollDelayMs(defaults, new Date(2026, 11, 28, 8, 59, 30))).toBe(30_000);
    expect(snapshotNextPollDelayMs(defaults, new Date(2026, 11, 28, 9, 0, 0))).toBe(60_000);
  });

  it('allows an explicit one-shot check while automatic polling is disabled', async () => {
    const disabledSettings = { ...settings, enabled: false };
    const api = new FixtureSnapshotApi();
    const cache = cacheAdapter();
    const state = stateAdapter();
    const { coordinator } = makeCoordinator({
      api,
      cache,
      state,
      settingsProvider: () => disabledSettings,
    });

    const status = await coordinator.poll(true);

    expect(status.kind).toBe('normal');
    expect(disabledSettings.enabled).toBe(false);
    expect(api.headCalls).toBe(1);
    expect(api.requests.map((request) => request.filename)).toEqual(MuseSnapshotFiles);
    expect(cache.current()?.manifest.revision).toBe(1);
    expect(state.get().lastKind).toBe('normal');
  });

  it('uses an identity scope that changes with repo, branch, mailbox, account, or PAT generation', () => {
    const base = snapshotSyncScopeKey(settings, 'work01', 'account-A', 'credential-1');
    expect(snapshotSyncScopeKey(settings, 'work01', 'account-A', 'credential-1')).toBe(base);
    expect(
      snapshotSyncScopeKey(
        { ...settings, owner: 'another-owner' },
        'work01',
        'account-A',
        'credential-1'
      )
    ).not.toBe(base);
    expect(
      snapshotSyncScopeKey(
        { ...settings, repository: 'another-repo' },
        'work01',
        'account-A',
        'credential-1'
      )
    ).not.toBe(base);
    expect(
      snapshotSyncScopeKey(
        { ...settings, branch: 'release' },
        'work01',
        'account-A',
        'credential-1'
      )
    ).not.toBe(base);
    expect(snapshotSyncScopeKey(settings, 'work02', 'account-A', 'credential-1')).not.toBe(base);
    expect(snapshotSyncScopeKey(settings, 'work01', 'account-B', 'credential-1')).not.toBe(base);
    expect(snapshotSyncScopeKey(settings, 'work01', 'account-A', 'credential-2')).not.toBe(base);
    const stableRevisionScope = snapshotSyncRevisionScopeKey(settings, 'work01', 'account-A');
    expect(snapshotSyncRevisionScopeKey(settings, 'work01', 'account-A')).toBe(stableRevisionScope);
    expect(
      snapshotSyncRevisionScopeKey(
        { ...settings, repository: 'another-repo' },
        'work01',
        'account-A'
      )
    ).not.toBe(stableRevisionScope);
    expect(snapshotSyncRevisionScopeKey(settings, 'work01', 'account-B')).not.toBe(
      stableRevisionScope
    );
  });

  it('invalidates in-flight work after repo, branch, account, PAT, or sync-enabled state changes', async () => {
    const cases = ['repository', 'branch', 'account', 'PAT', 'disabled'] as const;
    for (const field of cases) {
      let currentScope = 'source-A';
      const mutableSettings = { ...settings };
      const api = new FixtureSnapshotApi();
      let resolveHead: ((result: Awaited<ReturnType<SnapshotApi['getHead']>>) => void) | null =
        null;
      api.getHead = () =>
        new Promise<Awaited<ReturnType<SnapshotApi['getHead']>>>((resolve) => {
          resolveHead = resolve;
        });
      const state = stateAdapter();
      const cache = cacheAdapter();
      let lastStatus: SnapshotSyncStatus | null = null;
      const coordinator = new MuseSnapshotSyncCoordinator({
        api,
        cache,
        state,
        token: tokenAdapter(),
        settings: () => mutableSettings,
        scopeKey: () => currentScope,
        revisionScopeKey: () => (field === 'PAT' ? 'same-repository-account' : currentScope),
        onStatus: (status) => {
          lastStatus = status;
        },
      });

      const pending = coordinator.poll();
      for (let attempt = 0; attempt < 5 && !resolveHead; attempt++) await Promise.resolve();
      const releaseHead = resolveHead;
      if (!releaseHead) throw new Error(`Mock branch request was not entered for ${field}.`);
      if (field === 'repository') mutableSettings.repository = 'switched-repo';
      if (field === 'branch') mutableSettings.branch = 'release';
      if (field === 'account') currentScope = 'other-account';
      if (field === 'PAT') currentScope = 'new-pat-generation';
      if (field === 'disabled') mutableSettings.enabled = false;
      if (field !== 'disabled') currentScope = `${field}-changed`;
      coordinator.refreshScope();
      const savesAfterConfigurationSwitch = state.saveCalls;
      releaseHead({ status: 200, sha: commitA, etag: '"race-branch"' });

      const result = await pending;
      expect(result.kind).toBe('unconfigured');
      expect(coordinator.status().kind).toBe('unconfigured');
      expect(lastStatus?.kind).toBe('unconfigured');
      expect(api.requests).toHaveLength(0);
      expect(cache.current()).toBe(null);
      expect(state.saveCalls).toBe(savesAfterConfigurationSwitch);
      expect(state.logs).toHaveLength(0);
    }
  });

  it('discards a stale manifest response before fetching payloads or committing state', async () => {
    let currentScope = 'source-A';
    const api = new FixtureSnapshotApi();
    let resolveManifest: ((result: Awaited<ReturnType<SnapshotApi['getContent']>>) => void) | null =
      null;
    api.getContent = (_currentSettings, _sha, filename) => {
      api.requests.push({ filename, commitSha: commitA, etag: null });
      return new Promise<Awaited<ReturnType<SnapshotApi['getContent']>>>((resolve) => {
        resolveManifest = resolve;
      });
    };
    const state = stateAdapter();
    const cache = cacheAdapter();
    const coordinator = new MuseSnapshotSyncCoordinator({
      api,
      cache,
      state,
      token: tokenAdapter(),
      settings: () => settings,
      scopeKey: () => currentScope,
    });

    const pending = coordinator.poll();
    for (let attempt = 0; attempt < 5 && !resolveManifest; attempt++) await Promise.resolve();
    const releaseManifest = resolveManifest;
    if (!releaseManifest) throw new Error('Mock manifest request was not entered.');
    currentScope = 'source-B';
    coordinator.refreshScope();
    const savesAfterConfigurationSwitch = state.saveCalls;
    releaseManifest({ status: 200, etag: 'stale-etag', bytes: fixtureFiles()['manifest.json'] });

    expect((await pending).kind).toBe('unconfigured');
    expect(api.requests.map((request) => request.filename)).toEqual(['manifest.json']);
    expect(cache.current()).toBe(null);
    expect(state.saveCalls).toBe(savesAfterConfigurationSwitch);
    expect(state.logs).toHaveLength(0);
  });

  it('does not reuse a manual snapshot revision when a remote source is configured', async () => {
    const manualFiles = withManifest(fixtureFiles(), (manifest) => {
      manifest.revision = 99;
    });
    const manualSnapshot = loadProtocolV1SnapshotFromBuffers(manualFiles);
    const cache = cacheAdapter(manualSnapshot);
    const { coordinator, api } = makeCoordinator({ cache });

    const status = await coordinator.poll();

    expect(status.kind).toBe('normal');
    expect(cache.current()?.manifest.revision).toBe(1);
    expect(cache.getSourceScope()).toBe('test-scope');
    expect(api.requests[0].filename).toBe('manifest.json');
    expect(api.requests[0].etag).toBe(null);
  });

  it('warns from snapshot generation age even while polling succeeds and exports only safe log fields', () => {
    const now = Date.parse('2027-01-10T12:00:00Z');
    expect(snapshotDataIsStale('2027-01-10T11:31:00Z', now)).toBe(false);
    expect(snapshotDataIsStale('2027-01-10T11:30:00Z', now)).toBe(false);
    expect(snapshotDataIsStale('2027-01-10T11:29:00Z', now)).toBe(true);
    expect(snapshotDataIsStale(null, now)).toBe(false);
    expect(snapshotDataIsStale('not-a-date', now)).toBe(false);

    const exported = sanitizeSnapshotSyncLogExport(
      `${JSON.stringify({
        at: '2027-01-10T12:00:00Z',
        result: 'failed',
        code: 'authentication',
        revision: 2,
        pat: fakeToken,
        email: 'must-not-export@example.invalid',
      })}\nnot-json`
    );
    expect(exported).toContain('authentication');
    expect(exported).not.toContain(fakeToken);
    expect(exported).not.toContain('must-not-export');
  });

  it('separates exact, waiting, aging unmatched, candidate, ambiguous, and conflict states', () => {
    const loaded = loadProtocolV1SnapshotFromBuffers(fixtureFiles());
    const now = Date.parse('2027-01-10T00:00:00Z');
    const snapshot: ProtocolV1Snapshot = {
      ...loaded,
      mail_links: loaded.mail_links.map((link, index) => ({
        ...link,
        date_utc: index === 4 ? '2026-12-20T00:00:00Z' : index === 5 ? null : link.date_utc,
      })),
    };
    const matches = snapshot.mail_links.map((link, index) => ({
      mail_key: link.mail_key,
      status: ['exact', 'candidate', 'ambiguous', 'conflict', 'unmatched', 'unmatched'][index],
    }));
    expect(summarizeSnapshotMatches(snapshot, matches, true, now)).toEqual({
      exact: 1,
      waitingForEmailSync: 2,
      longUnmatched: 0,
      unmatched: 0,
      candidate: 1,
      ambiguous: 1,
      conflict: 1,
    });
    expect(summarizeSnapshotMatches(snapshot, matches, false, now)).toEqual({
      exact: 1,
      waitingForEmailSync: 0,
      longUnmatched: 1,
      unmatched: 1,
      candidate: 1,
      ambiguous: 1,
      conflict: 1,
    });
  });

  it('commits validated snapshot bytes before accepting ETag, then recovers with 304', async () => {
    const { api, cache, state, coordinator } = makeCoordinator();
    const accepted = await coordinator.poll();
    expect(accepted.kind).toBe('normal');
    expect(cache.current()?.manifest.revision).toBe(1);
    expect(state.get().acceptedEtag).toBe(api.headEtag);
    expect(state.get().acceptedCommitSha).toBe(commitA);
    expect(api.requests.map((request) => request.commitSha)).toEqual(
      Array(MuseSnapshotFiles.length).fill(commitA)
    );
    expect(api.sequence).toEqual([
      'GET branch SHA',
      ...MuseSnapshotFiles.map((filename) => `GET ${filename} @ ${commitA}`),
    ]);

    api.requests = [];
    api.sequence = [];
    const notModified = await coordinator.poll();
    expect(notModified.kind).toBe('normal');
    expect(api.requests).toHaveLength(0);
    expect(state.logs.map((event) => event.code)).toContain('http-304-branch');
    expect(api.sequence).toEqual(['GET branch SHA If-None-Match']);
  });

  it('uses a conditional branch request for unchanged content and no stale ETag across scopes', async () => {
    const { api, cache, state, coordinator } = makeCoordinator();
    await coordinator.poll();
    expect(api.headCalls).toBe(1);
    expect(api.requests.map((request) => request.filename)).toEqual([...MuseSnapshotFiles]);

    api.requests = [];
    await coordinator.poll();
    expect(api.headCalls).toBe(2);
    expect(api.requests).toHaveLength(0);
    expect(api.headEtags[1]).toBe(api.headEtag);

    api.requests = [];
    const switched = makeCoordinator({
      api,
      cache,
      state,
      scopeKey: () => 'different-repo-branch-mailbox-account-pat',
    });
    const status = await switched.coordinator.poll();
    expect(status.kind).toBe('normal');
    expect(api.requests.map((request) => request.filename)).toEqual([...MuseSnapshotFiles]);
    expect(api.requests[0].etag).toBe(null);
    expect(api.headEtags.at(-1)).toBe(null);
    expect(state.get().scopeKey).toBe('different-repo-branch-mailbox-account-pat');
    expect(cache.getSourceScope()).toBe('different-repo-branch-mailbox-account-pat');
  });

  it('revalidates payload files when the branch advances with the same manifest revision', async () => {
    const { api, cache, state, coordinator } = makeCoordinator();
    await coordinator.poll();
    const originalDigest = cache.current()?.snapshotDigest;
    const originalEtag = state.get().acceptedEtag;
    expect(state.get().acceptedCommitSha).toBe(commitA);

    api.head = commitB;
    const changedPayload = Buffer.from(
      api.files['directories.json'].toString('utf8').replace('Alpha Displays', 'Alpha Changed'),
      'utf8'
    );
    api.files = { ...api.files, 'directories.json': changedPayload };
    api.requests = [];
    api.sequence = [];

    const status = await coordinator.poll();

    expect(status.kind).toBe('snapshot-corrupt');
    expect(status.detailCode).toBe('corrupt');
    expect(api.sequence[0]).toBe('GET branch SHA If-None-Match');
    expect(api.requests.map((request) => request.filename)).toEqual([
      'manifest.json',
      'directories.json',
      'customers.json',
      'projects.json',
      'mail_links.json',
    ]);
    expect(api.requests.every((request) => request.commitSha === commitB)).toBe(true);
    expect(api.requests[0].etag).toBe(null);
    expect(cache.current()?.snapshotDigest).toBe(originalDigest);
    expect(state.get().acceptedCommitSha).toBe(commitA);
    expect(state.get().acceptedEtag).toBe(originalEtag);
  });

  it('keeps the accepted revision floor when the PAT generation changes for the same source', async () => {
    const api = new FixtureSnapshotApi();
    api.files = withManifest(fixtureFiles(), (manifest) => {
      manifest.revision = 2;
      manifest.updated_at = '2026-12-30T00:00:00Z';
    });
    const state = stateAdapter();
    const cache = cacheAdapter();
    let credentialScope = 'source-pat-1';
    const revisionScope = () => 'same-repository-branch-mailbox-account';
    const coordinator = new MuseSnapshotSyncCoordinator({
      api,
      cache,
      state,
      token: tokenAdapter(),
      settings: () => settings,
      scopeKey: () => credentialScope,
      revisionScopeKey: revisionScope,
    });

    await coordinator.poll();
    const digest = cache.current()?.snapshotDigest;
    expect(state.get().acceptedRevision).toBe(2);
    expect(state.get().acceptedEtag).toBe(api.headEtag);

    credentialScope = 'source-pat-2';
    api.head = commitB;
    api.files = fixtureFiles(); // revision 1 from the same repository must remain below the floor.
    coordinator.refreshScope();
    expect(state.get().acceptedEtag).toBe(null);
    expect(state.get().acceptedRevision).toBe(2);

    api.requests = [];
    const status = await coordinator.poll();
    expect(status.detailCode).toBe('revision-rollback');
    expect(api.requests.map((request) => request.filename)).toEqual(['manifest.json']);
    expect(cache.current()?.snapshotDigest).toBe(digest);
    expect(cache.getSourceScope()).toBe('source-pat-1');
    expect(state.get().acceptedRevision).toBe(2);
    expect(state.get().acceptedEtag).toBe(null);
  });

  it('rejects same-revision different content after the PAT generation changes', async () => {
    const api = new FixtureSnapshotApi();
    api.files = withManifest(fixtureFiles(), (manifest) => {
      manifest.revision = 2;
      manifest.updated_at = '2026-12-30T00:00:00Z';
    });
    const state = stateAdapter();
    const cache = cacheAdapter();
    let credentialScope = 'source-pat-1';
    const coordinator = new MuseSnapshotSyncCoordinator({
      api,
      cache,
      state,
      token: tokenAdapter(),
      settings: () => settings,
      scopeKey: () => credentialScope,
      revisionScopeKey: () => 'same-repository-branch-mailbox-account',
    });
    await coordinator.poll();
    const digest = cache.current()?.snapshotDigest;

    credentialScope = 'source-pat-2';
    coordinator.refreshScope();
    const files = fixtureFiles();
    const directories = JSON.parse(files['directories.json'].toString('utf8'));
    directories.directories[0].name = 'Changed at the same revision';
    const directoryBytes = Buffer.from(JSON.stringify(directories), 'utf8');
    files['directories.json'] = directoryBytes;
    files['manifest.json'] = withManifest(files, (manifest) => {
      manifest.revision = 2;
      manifest.updated_at = '2026-12-31T00:00:00Z';
      manifest.files['directories.json'] = {
        bytes: directoryBytes.byteLength,
        sha256: crypto.createHash('sha256').update(directoryBytes).digest('hex'),
      };
    })['manifest.json'];
    api.head = commitB;
    api.files = files;

    const status = await coordinator.poll();
    expect(status.detailCode).toBe('revision-collision');
    expect(cache.current()?.snapshotDigest).toBe(digest);
    expect(state.get().acceptedRevision).toBe(2);
    expect(state.get().acceptedEtag).toBe(null);
  });

  it('invalidates an accepted ETag when a manual import replaces the current cache', async () => {
    const { api, cache, state, coordinator } = makeCoordinator();
    await coordinator.poll();
    const manualImport = withManifest(fixtureFiles(), (manifest) => {
      manifest.revision = 2;
      manifest.updated_at = '2026-12-30T00:00:00Z';
    });
    expect(cache.accept(manualImport)).toBe('accept');
    const status = await coordinator.poll();
    expect(status.detailCode).toBe('revision-rollback');
    expect(api.requests[api.requests.length - 1].etag).toBe(null);
    expect(cache.current()?.manifest.revision).toBe(2);
    expect(state.get().acceptedSnapshotDigest).not.toBe(cache.current()?.snapshotDigest);
  });

  it('pins every file read to one commit even when the branch advances mid-download', async () => {
    const files = fixtureFiles();
    const observedRefs: string[] = [];
    let branchHead = commitA;
    const server = http.createServer((request, response) => {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      if (url.pathname.endsWith('/commits/main')) {
        response.setHeader('etag', `"${branchHead}"`);
        if (request.headers['if-none-match'] === `"${branchHead}"`) {
          response.statusCode = 304;
          response.end();
          return;
        }
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ sha: branchHead }));
        return;
      }
      const match = url.pathname.match(/\/contents\/([^/]+)$/);
      if (!match) {
        response.statusCode = 404;
        response.end('{}');
        return;
      }
      const filename = decodeURIComponent(match[1]) as MuseSnapshotFile;
      const ref = url.searchParams.get('ref') || '';
      observedRefs.push(ref);
      if (observedRefs.length === 1) branchHead = commitB;
      const bytes = files[filename];
      response.setHeader('content-type', 'application/json');
      if (filename === 'manifest.json') response.setHeader('etag', '"mock-etag"');
      response.end(
        JSON.stringify({
          path: filename,
          sha: gitBlobSha(bytes),
          encoding: 'base64',
          content: bytes.toString('base64'),
        })
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const client = new GitHubSnapshotClient(localFetch, `http://127.0.0.1:${address.port}`, 3000);
    try {
      const head = await client.getHead(settings, fakeToken);
      expect(head.status).toBe(200);
      if (head.status !== 200) throw new Error('Expected a fresh branch SHA.');
      expect(head.sha).toBe(commitA);
      for (const filename of MuseSnapshotFiles) {
        const result = await client.getContent(settings, head.sha, filename, fakeToken);
        expect(result.status).toBe(200);
      }
      expect(observedRefs).toEqual(Array(MuseSnapshotFiles.length).fill(commitA));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('retains the last good snapshot and accepted ETag for corrupt, older, and same-revision changes', async () => {
    const { api, cache, state, coordinator } = makeCoordinator();
    api.files = withManifest(fixtureFiles(), (manifest) => {
      manifest.revision = 2;
      manifest.updated_at = '2026-12-29T00:00:00Z';
    });
    await coordinator.poll();
    const originalDigest = cache.current()?.snapshotDigest;
    const originalEtag = state.get().acceptedEtag;

    api.head = commitB;
    const brokenCustomers = Buffer.from('{ broken json');
    api.files = withManifest({ ...api.files, 'customers.json': brokenCustomers }, (manifest) => {
      manifest.revision = 3;
      manifest.updated_at = '2027-01-02T00:00:00Z';
      manifest.files['customers.json'] = {
        bytes: brokenCustomers.byteLength,
        sha256: crypto.createHash('sha256').update(Buffer.from('different bytes')).digest('hex'),
      };
    });
    const corrupt = await coordinator.poll();
    expect(corrupt.kind).toBe('snapshot-corrupt');
    expect(cache.current()?.snapshotDigest).toBe(originalDigest);
    expect(state.get().acceptedEtag).toBe(originalEtag);

    api.files = withManifest(fixtureFiles(), (manifest) => {
      manifest.revision = 1;
      manifest.updated_at = '2027-01-01T00:00:00Z';
    });
    const older = await coordinator.poll();
    expect(older.kind).toBe('sync-error');
    expect(older.detailCode).toBe('revision-rollback');
    expect(cache.current()?.snapshotDigest).toBe(originalDigest);

    api.files = withManifest(fixtureFiles(), (manifest) => {
      manifest.revision = 2;
      manifest.updated_at = '2027-01-03T00:00:00Z';
    });
    api.requests = [];
    const collision = await coordinator.poll();
    expect(collision.kind).toBe('sync-error');
    expect(collision.detailCode).toBe('revision-collision');
    expect(cache.current()?.snapshotDigest).toBe(originalDigest);
    expect(state.get().acceptedEtag).toBe(originalEtag);
    expect(api.requests).toHaveLength(1);
  });

  it('does not get stuck on 304 after an uncommitted attempt and deduplicates concurrent polls', async () => {
    const { api, state, coordinator } = makeCoordinator();
    const cache = cacheAdapter();
    const local = makeCoordinator({ api, cache, state });
    api.files = { ...api.files, 'projects.json': Buffer.from('invalid') };
    const rejected = await local.coordinator.poll();
    expect(rejected.kind).toBe('snapshot-corrupt');
    expect(state.get().acceptedEtag).toBe(null);

    api.files = fixtureFiles();
    const first = coordinator.poll();
    const second = coordinator.poll();
    const [firstStatus, secondStatus] = await Promise.all([first, second]);
    expect(firstStatus.kind).toBe('normal');
    expect(secondStatus.kind).toBe('normal');
    expect(api.headCalls).toBe(2); // one earlier failed attempt, one deduplicated pair
    expect(state.get().acceptedEtag).toBe(api.headEtag);
  });

  it('classifies authentication, rate limits, and offline cache without dropping accepted data', async () => {
    const { api, cache, coordinator } = makeCoordinator();
    await coordinator.poll();
    const digest = cache.current()?.snapshotDigest;
    const cases: [SnapshotSyncFault, SnapshotSyncStatus['kind']][] = [
      [new SnapshotSyncFault('authentication', 'http-401'), 'authentication-required'],
      [new SnapshotSyncFault('authentication', 'http-403-forbidden'), 'authentication-required'],
      [new SnapshotSyncFault('rate-limit', 'http-429-rate-limited', 5000), 'rate-limited'],
      [new SnapshotSyncFault('network', 'network-unavailable'), 'offline-cache'],
      [new SnapshotSyncFault('timeout', 'request-timeout'), 'offline-cache'],
    ];
    for (const [fault, kind] of cases) {
      api.fault = fault;
      const status = await coordinator.poll();
      expect(status.kind).toBe(kind);
      expect(status.detailCode).toBe(
        fault.code === 'network' || fault.code === 'timeout' || fault.code === 'authentication'
          ? fault.message
          : fault.code
      );
      expect(cache.current()?.snapshotDigest).toBe(digest);
    }
    api.fault = null;
    api.files = fixtureFiles();
    const recovered = await coordinator.poll();
    expect(recovered.kind).toBe('normal');
    expect(cache.current()?.snapshotDigest).toBe(digest);
  });

  it('reports cache commit and sync-state persistence failures by exact safe stage', async () => {
    const cacheWriteError = Object.assign(new Error('private filesystem detail'), {
      stageCode: 'snapshot-cache-write-failed',
    });
    const cache = {
      ...cacheAdapter(),
      accept: () => {
        throw cacheWriteError;
      },
    } as ReturnType<typeof cacheAdapter>;
    const cacheFailure = await makeCoordinator({ cache }).coordinator.poll();
    expect(cacheFailure.detailCode).toBe('snapshot-cache-write-failed');
    expect(cacheFailure.detailCode).not.toContain('private filesystem detail');

    const syncState = stateAdapter();
    syncState.save = () => {
      throw new Error('private config write detail');
    };
    const stateFailureParts = makeCoordinator({ state: syncState });
    const stateFailure = await stateFailureParts.coordinator.poll();
    expect(stateFailure.detailCode).toBe('sync-state-write-failed');
    expect(stateFailureParts.cache.current()?.manifest.revision).toBe(1);
    expect(syncState.get().acceptedEtag).toBe(null);
  });

  it('reports a cache adapter decision mismatch separately from a failed cache write', async () => {
    const cache = {
      ...cacheAdapter(),
      accept: () => 'same' as const,
    } as ReturnType<typeof cacheAdapter>;
    const { coordinator } = makeCoordinator({ cache });
    const status = await coordinator.poll();
    expect(status.detailCode).toBe('snapshot-commit-state-mismatch');
  });

  it('returns to a full 200 request after restart without accepted state', async () => {
    const { api, cache, state, coordinator } = makeCoordinator();
    await coordinator.poll();
    const restartedState = stateAdapter();
    const restarted = makeCoordinator({
      api,
      cache: cacheAdapter(cache.current()),
      state: restartedState,
    });
    const status = await restarted.coordinator.poll();
    expect(status.kind).toBe('normal');
    expect(api.requests[api.requests.length - 1].etag).toBe(null);
    expect(restartedState.get().acceptedEtag).toBe(api.headEtag);
  });

  it('uses a local GitHub API double and rejects authentication/rate-limit responses', async () => {
    let responseStatus = 200;
    let remaining = '1';
    const server = http.createServer((request, response) => {
      if (responseStatus === 200 && request.headers['if-none-match'] === '"branch-etag"') {
        response.statusCode = 304;
        response.setHeader('etag', '"branch-etag"');
        response.end();
        return;
      }
      response.statusCode = responseStatus;
      response.setHeader('content-type', 'application/json');
      response.setHeader('x-ratelimit-remaining', remaining);
      response.setHeader('retry-after', '2');
      response.setHeader('etag', '"branch-etag"');
      response.end(JSON.stringify({ sha: commitA }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const client = new GitHubSnapshotClient(localFetch, `http://127.0.0.1:${address.port}`, 100);
    try {
      const head = await client.getHead(settings, fakeToken);
      expect(head.status).toBe(200);
      if (head.status !== 200) throw new Error('Expected a fresh branch SHA.');
      expect(head.sha).toBe(commitA);
      const notModified = await client.getHead(settings, fakeToken, head.etag);
      expect(notModified).toEqual({ status: 304, etag: '"branch-etag"' });
      responseStatus = 401;
      let unauthorized: SnapshotSyncFault | null = null;
      try {
        await client.getHead(settings, fakeToken);
      } catch (error) {
        unauthorized = error as SnapshotSyncFault;
      }
      expect(unauthorized?.code).toBe('authentication');

      responseStatus = 403;
      remaining = '0';
      let limited: SnapshotSyncFault | null = null;
      try {
        await client.getHead(settings, fakeToken);
      } catch (error) {
        limited = error as SnapshotSyncFault;
      }
      expect(limited?.code).toBe('rate-limit');
      expect(limited?.retryAfterMs).toBe(2000);

      responseStatus = 429;
      let tooMany: SnapshotSyncFault | null = null;
      try {
        await client.getHead(settings, fakeToken);
      } catch (error) {
        tooMany = error as SnapshotSyncFault;
      }
      expect(tooMany?.code).toBe('rate-limit');

      responseStatus = 502;
      let unavailable: SnapshotSyncFault | null = null;
      try {
        await client.getHead(settings, fakeToken);
      } catch (error) {
        unavailable = error as SnapshotSyncFault;
      }
      expect(unavailable?.code).toBe('network');
      expect(unavailable?.message).toBe('http-502-branch-head');

      let manifestUnavailable: SnapshotSyncFault | null = null;
      try {
        await client.getContent(settings, commitA, 'manifest.json', fakeToken);
      } catch (error) {
        manifestUnavailable = error as SnapshotSyncFault;
      }
      expect(manifestUnavailable?.message).toBe('http-502-manifest');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('records only a safe transport code when fetch rejects', async () => {
    const failure = Object.assign(new TypeError('unsafe fetch detail'), {
      cause: { code: 'ENOTFOUND', message: 'must-not-be-persisted' },
    });
    const fetcher = (async () => {
      throw failure;
    }) as typeof fetch;
    const client = new GitHubSnapshotClient(fetcher);
    let fault: SnapshotSyncFault | null = null;
    try {
      await client.getHead(settings, fakeToken);
    } catch (error) {
      fault = error as SnapshotSyncFault;
    }
    expect(fault?.code).toBe('network');
    expect(fault?.message).toBe('network-enotfound-branch-head');
    expect(fault?.message).not.toContain('must-not-be-persisted');
  });

  it('measures active poll completion with a local mock while the branch advances mid-read', async () => {
    const outputDirectory = process.env.MUSE_SYNC_REVIEW_OUTPUT_DIR;
    const tracePath = outputDirectory
      ? path.join(outputDirectory, 'mock-api-timing-trace.jsonl')
      : null;
    const trace = (stage: string, extra: Record<string, unknown> = {}) => {
      if (tracePath) fs.appendFileSync(tracePath, `${JSON.stringify({ stage, ...extra })}\n`);
    };
    if (tracePath) fs.writeFileSync(tracePath, '');
    const firstFiles = fixtureFiles();
    const nextFiles = withManifest(firstFiles, (manifest) => {
      manifest.revision = 2;
      manifest.updated_at = '2027-01-10T12:00:00Z';
    });
    const initial = loadProtocolV1SnapshotFromBuffers(firstFiles);
    const cache = cacheAdapter(initial);
    cache.accept(firstFiles, { sourceScopeKey: 'timing-scope', replaceExisting: true });
    const priorState = stateAdapter({
      scopeKey: 'timing-scope',
      acceptedCommitSha: 'c'.repeat(40),
      acceptedSnapshotDigest: initial.snapshotDigest,
      acceptedEtag: '"r1-manifest"',
      lastKind: 'normal',
    });
    const serverRequests: { route: string; ref: string | null; ifNoneMatch: string | null }[] = [];
    let branchHead = commitA;
    const server = http.createServer((request, response) => {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      const route = url.pathname;
      serverRequests.push({
        route,
        ref: url.searchParams.get('ref'),
        ifNoneMatch: (request.headers['if-none-match'] as string | undefined) ?? null,
      });
      trace('request', { route, ref: url.searchParams.get('ref') });
      const delayUntil = Date.now() + 25;
      while (Date.now() < delayUntil) {
        // A small deterministic mock-server delay without depending on the spec runner's timer.
      }
      response.setHeader('content-type', 'application/json');
      if (route.endsWith('/commits/main')) {
        response.setHeader('etag', `"${branchHead}"`);
        if (request.headers['if-none-match'] === `"${branchHead}"`) {
          response.statusCode = 304;
          response.end();
          trace('response', { route, status: 304 });
          return;
        }
        response.end(JSON.stringify({ sha: branchHead }));
        trace('response', { route });
        return;
      }
      const match = route.match(/\/contents\/([^/]+)$/);
      if (!match) {
        response.statusCode = 404;
        response.end('{}');
        trace('response', { route, status: 404 });
        return;
      }
      const filename = decodeURIComponent(match[1]) as MuseSnapshotFile;
      if (filename === 'manifest.json') {
        response.setHeader('etag', '"r2-manifest"');
        branchHead = commitB;
      }
      const bytes = nextFiles[filename];
      response.end(
        JSON.stringify({
          path: filename,
          sha: gitBlobSha(bytes),
          encoding: 'base64',
          content: bytes.toString('base64'),
        })
      );
      trace('response', { route });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    trace('listening');
    const address = server.address() as { port: number };
    const client = new GitHubSnapshotClient(localFetch, `http://127.0.0.1:${address.port}`, 3000);
    const coordinator = new MuseSnapshotSyncCoordinator({
      api: client,
      cache,
      state: priorState,
      token: tokenAdapter(),
      settings: () => settings,
      scopeKey: () => 'timing-scope',
    });
    const pollStartedAt = Date.now();
    try {
      trace('poll-start');
      const status = await coordinator.poll();
      trace('poll-resolved', { status: status.kind, revision: status.revision });
      const activePollCompletedAt = Date.now();
      const activePollCompletionMs = activePollCompletedAt - pollStartedAt;
      expect(status.kind).toBe('normal');
      expect(cache.current()?.manifest.revision).toBe(2);
      expect(serverRequests).toHaveLength(6);
      expect(serverRequests[0].route).toContain('/commits/main');
      expect(serverRequests.slice(1).every((request) => request.ref === commitA)).toBe(true);
      expect(branchHead).toBe(commitB);
      expect(serverRequests[1].ifNoneMatch).toBe(null);
      expect(activePollCompletionMs).toBeLessThan(120_000);
      const timingMeasurement = {
        mockDelayMs: 25,
        activePollCompletionMs,
        requestCount: serverRequests.length,
        initialPinnedCommit: commitA,
        branchAfterAdvance: branchHead,
        revisionVisible: cache.current()?.manifest.revision,
      };
      console.log(`[MUSE-ACTIVE-POLL-TIMING] ${JSON.stringify(timingMeasurement)}`);
      if (outputDirectory) {
        fs.mkdirSync(outputDirectory, { recursive: true });
        fs.writeFileSync(
          path.join(outputDirectory, 'mock-api-timing.json'),
          `${JSON.stringify(timingMeasurement, null, 2)}\n`
        );
      }
    } finally {
      trace('server-close-start');
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      trace('server-close-done');
    }
  });
});
