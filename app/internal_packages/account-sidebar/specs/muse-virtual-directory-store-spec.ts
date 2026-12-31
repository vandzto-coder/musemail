import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseStore } from 'mailspring-exports';
import MuseVirtualDirectoryStore, {
  MuseVirtualDirectoryStore as MuseVirtualDirectoryStoreClass,
} from '../lib/muse-virtual-directory-store';
import {
  MuseVirtualDirectoryData,
  parseMuseVirtualDirectoryData,
  resolveMuseMessages,
  rootsForRealFolder,
} from '../lib/muse-virtual-directory-model';
import { loadProtocolV1Snapshot } from '../lib/muse-protocol-v1';

function protocolFixtureRoot() {
  return path.join(
    AppEnv.getLoadSettings().resourcePath,
    'internal_packages',
    'account-sidebar',
    'fixtures',
    'protocol-v1'
  );
}

describe('Muse virtual directory mapping resolution', () => {
  it('resolves one external mail ID to one local message ID', () => {
    expect(
      resolveMuseMessages(['muse-a'], [{ museMailId: 'muse-a', localMessageId: 'local-a' }])
    ).toEqual({ messageIds: ['local-a'], unresolved: [] });
  });

  it('does not guess when a mapping is absent or ambiguous', () => {
    expect(
      resolveMuseMessages(
        ['missing', 'ambiguous'],
        [
          { museMailId: 'ambiguous', localMessageId: 'local-a' },
          { museMailId: 'ambiguous', localMessageId: 'local-b' },
        ]
      )
    ).toEqual({
      messageIds: [],
      unresolved: [
        { museMailId: 'missing', reason: 'missing-mapping' },
        { museMailId: 'ambiguous', reason: 'ambiguous-mapping' },
      ],
    });
  });

  it('deduplicates repeated identical mapping rows and preserves shared folder references', () => {
    expect(
      resolveMuseMessages(
        ['muse-a', 'muse-a'],
        [
          { museMailId: 'muse-a', localMessageId: 'local-a' },
          { museMailId: 'muse-a', localMessageId: 'local-a' },
        ]
      )
    ).toEqual({ messageIds: ['local-a'], unresolved: [] });
  });

  it('mounts roots under any real folder, including Inbox, and accepts a path locator', () => {
    const data: MuseVirtualDirectoryData = {
      virtualRoots: [
        { id: 'inbox-root', name: 'Inbox root', accountId: 'a1', realFolderId: 'inbox-id' },
        { id: 'sent-root', name: 'Sent root', accountId: 'a1', realFolderPath: 'Sent' },
        { id: 'other-account', name: 'Other account', accountId: 'a2', realFolderId: 'inbox-id' },
      ],
      mailMappings: [],
    };

    expect(rootsForRealFolder(data, 'inbox-id', 'INBOX', 'a1').map((root) => root.id)).toEqual([
      'inbox-root',
    ]);
    expect(rootsForRealFolder(data, 'other-id', 'Sent', 'a1').map((root) => root.id)).toEqual([
      'sent-root',
    ]);
    expect(rootsForRealFolder(data, 'inbox-id', 'INBOX', 'a2').map((root) => root.id)).toEqual([
      'other-account',
    ]);
  });

  it('allows one virtual directory to reference mail from Inbox, Sent, and Archive', () => {
    const data = parseMuseVirtualDirectoryData({
      virtualRoots: [
        {
          id: 'root',
          name: 'Mounted under Inbox',
          realFolderId: 'inbox-id',
          children: [
            {
              id: 'cross-folder',
              name: 'Cross-folder view',
              museMailIds: ['from-inbox', 'from-sent', 'from-archive'],
              children: [{ id: 'deep-node', name: 'Deep', museMailIds: ['from-archive'] }],
            },
            { id: 'another-view', name: 'Shared reference', museMailIds: ['from-inbox'] },
          ],
        },
      ],
      mailMappings: [
        { museMailId: 'from-inbox', localMessageId: 'local-inbox' },
        { museMailId: 'from-sent', localMessageId: 'local-sent' },
        { museMailId: 'from-archive', localMessageId: 'local-archive' },
      ],
    });
    const syntheticPhysicalLocations = {
      'local-inbox': 'inbox-id',
      'local-sent': 'sent-id',
      'local-archive': 'archive-id',
    };
    const crossFolderNode = data.virtualRoots[0].children[0];
    const resolved = resolveMuseMessages(crossFolderNode.museMailIds, data.mailMappings);

    expect(resolved.messageIds).toEqual(['local-inbox', 'local-sent', 'local-archive']);
    expect(resolved.messageIds.map((id) => syntheticPhysicalLocations[id])).toEqual([
      'inbox-id',
      'sent-id',
      'archive-id',
    ]);
    expect(
      resolveMuseMessages(data.virtualRoots[0].children[1].museMailIds, data.mailMappings)
    ).toEqual({
      messageIds: ['local-inbox'],
      unresolved: [],
    });
    expect(data.virtualRoots[0].children[0].children[0].id).toBe('deep-node');
  });

  it('recognizes legacy virtual directory IDs at arbitrary depth', () => {
    const store = MuseVirtualDirectoryStore as any;
    const previous = {
      snapshot: store._snapshot,
      binding: store._binding,
      legacyData: store._legacyData,
    };
    store._binding = { mailbox_key: 'fixture' };
    store._snapshot = {
      manifest: { mailbox_key: 'fixture' },
      directories: [],
      dir_aliases: [],
      tombstones: [],
    };
    store._legacyData = {
      virtualRoots: [
        {
          id: 'root',
          children: [{ id: 'child', children: [{ id: 'grandchild', children: [] }] }],
        },
      ],
      mailMappings: [],
    };

    expect(store.canonicalDirectoryId('grandchild')).toBe('grandchild');

    store._snapshot = previous.snapshot;
    store._binding = previous.binding;
    store._legacyData = previous.legacyData;
  });

  it('loads the synthetic JSON fixture with shared references and unmatched records', () => {
    const fixturePath = path.join(
      AppEnv.getLoadSettings().resourcePath,
      'internal_packages',
      'account-sidebar',
      'fixtures',
      'virtual-folders.example.json'
    );
    const data = parseMuseVirtualDirectoryData(JSON.parse(fs.readFileSync(fixturePath, 'utf8')));
    const root = rootsForRealFolder(data, 'mock-inbox', 'INBOX', 'mock-account')[0];
    const crossFolder = root.children.find((child) => child.id === 'mock-cross-folder');
    const sharedReference = root.children.find(
      (child) => child.id === 'mock-shared-message-reference'
    );

    expect(resolveMuseMessages(crossFolder.museMailIds, data.mailMappings).messageIds).toEqual([
      'mock-local-inbox-message',
      'mock-local-sent-message',
      'mock-local-archive-message',
    ]);
    expect(resolveMuseMessages(sharedReference.museMailIds, data.mailMappings).messageIds).toEqual([
      'mock-local-inbox-message',
    ]);
    expect(
      resolveMuseMessages(root.children[2].museMailIds, data.mailMappings).unresolved.map(
        (entry) => entry.reason
      )
    ).toEqual(['missing-mapping', 'ambiguous-mapping']);
  });

  it('persists only exact matches for the active protocol source after local rematch', async () => {
    const snapshot = loadProtocolV1Snapshot(protocolFixtureRoot());
    const message = {
      id: 'L1',
      accountId: 'synthetic-account',
      headerMessageId: '<example001@ALPHA.EXAMPLE>',
      from: [{ email: 'alice@alpha.example' }],
      subject: 'po1001 shipment schedule',
      date: new Date(1798429080 * 1000),
      dateEstimated: true,
      draft: false,
      deletedStub: false,
    };
    const matchesFile = path.join(os.tmpdir(), `muse-exact-rematch-${Date.now()}.json`);
    const store = Object.create(MuseVirtualDirectoryStoreClass.prototype) as any;
    Object.assign(store, {
      _snapshot: snapshot,
      _snapshotSourceScopeKey: 'source-A',
      _activeRemoteSourceScopeKey: 'source-A',
      _binding: { mailbox_key: 'demo', account_id: 'synthetic-account' },
      _legacyData: { virtualRoots: [], mailMappings: [] },
      _data: { virtualRoots: [], mailMappings: [] },
      _matches: [],
      _pendingMountIds: [],
      _matchesFile: matchesFile,
      _rematching: false,
      _rematchAgain: false,
      _findLocalMessages: async (accountId: string) => {
        expect(accountId).toBe('synthetic-account');
        return [message];
      },
      _foldersForAccount: () => [],
      trigger: () => undefined,
    });

    try {
      await store._runRematch();

      expect(store.matchesCurrentSnapshot()).toBe(true);

      const exact = store
        .matchRecords()
        .find((match: any) => match.mail_key === 'mk_e7cf3b9ef73d5718849c8077d09decaa');
      expect(exact).toEqual({
        mail_key: 'mk_e7cf3b9ef73d5718849c8077d09decaa',
        status: 'exact',
        local_message_id: 'L1',
      });
      const persisted = JSON.parse(fs.readFileSync(matchesFile, 'utf8'));
      expect(persisted.account_id).toBe('synthetic-account');
      expect(persisted.source_scope_key).toBe('source-A');
      expect(persisted.snapshot_digest).toBe(snapshot.snapshotDigest);
      expect(persisted.matches.filter((match: any) => match.status === 'exact')).toHaveLength(1);

      store._matchedSnapshot = null;
      expect(store.matchesCurrentSnapshot()).toBe(false);
    } finally {
      fs.rmSync(matchesFile, { force: true });
    }
  });

  it('rejects malformed JSON data without treating partial mappings as matches', () => {
    expect(() =>
      parseMuseVirtualDirectoryData({
        virtualRoots: [{ id: 'root', name: 'Root' }],
        mailMappings: [],
      })
    ).toThrow('Root virtual directory root must identify a real folder mount.');
    expect(() =>
      parseMuseVirtualDirectoryData({
        virtualRoots: [],
        mailMappings: [{ museMailId: 'external', localMessageId: '' }],
      })
    ).toThrow('Every mail mapping must contain non-empty museMailId and localMessageId values.');
    expect(() =>
      parseMuseVirtualDirectoryData({
        virtualRoots: [
          {
            id: 'same-id',
            name: 'Root A',
            realFolderId: 'inbox',
            children: [{ id: 'same-id', name: 'Duplicate child' }],
          },
        ],
        mailMappings: [],
      })
    ).toThrow('Virtual directory id same-id is not unique within its account scope.');
  });

  it('reloads local JSON and keeps the last valid tree on an invalid edit', () => {
    const filePath = path.join(AppEnv.getConfigDirPath(), 'muse', 'virtual-folders.json');
    const previousFile = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    const firstTree = {
      virtualRoots: [{ id: 'runtime-first', name: 'First', realFolderId: 'inbox' }],
      mailMappings: [],
    };
    const secondTree = {
      virtualRoots: [{ id: 'runtime-second', name: 'Second', realFolderId: 'sent' }],
      mailMappings: [],
    };
    try {
      fs.writeFileSync(filePath, JSON.stringify(firstTree));
      MuseVirtualDirectoryStore.reload();
      expect(MuseVirtualDirectoryStore.data().virtualRoots.map((root) => root.id)).toEqual([
        'runtime-first',
      ]);

      fs.writeFileSync(filePath, JSON.stringify(secondTree));
      MuseVirtualDirectoryStore.reload();
      expect(MuseVirtualDirectoryStore.data().virtualRoots.map((root) => root.id)).toEqual([
        'runtime-second',
      ]);

      fs.writeFileSync(filePath, '{ invalid json');
      MuseVirtualDirectoryStore.reload();
      expect(MuseVirtualDirectoryStore.data().virtualRoots.map((root) => root.id)).toEqual([
        'runtime-second',
      ]);
    } finally {
      if (previousFile == null) {
        fs.rmSync(filePath, { force: true });
      } else {
        fs.writeFileSync(filePath, previousFile);
      }
      MuseVirtualDirectoryStore.reload();
    }
  });

  it('discards an asynchronous rematch after its source scope changes', async () => {
    const snapshot = loadProtocolV1Snapshot(protocolFixtureRoot());
    const legacyData: MuseVirtualDirectoryData = { virtualRoots: [], mailMappings: [] };
    const matchesFile = path.join(os.tmpdir(), `muse-stale-rematch-${Date.now()}.json`);
    const store = Object.create(MuseVirtualDirectoryStoreClass.prototype) as any;
    let resolveQuery: ((messages: any[]) => void) | null = null;
    const query = new Promise<any[]>((resolve) => {
      resolveQuery = resolve;
    });
    const findAllSpy = spyOn(DatabaseStore, 'findAll').andCallFake(
      () => ({ background: () => query }) as any
    );
    Object.assign(store, {
      _snapshot: snapshot,
      _snapshotSourceScopeKey: 'source-A',
      _activeRemoteSourceScopeKey: 'source-A',
      _binding: { mailbox_key: 'demo', account_id: 'synthetic-account' },
      _legacyData: legacyData,
      _data: {
        virtualRoots: [{ id: 'remote-root', name: 'Remote root' }],
        mailMappings: [],
      },
      _matches: [],
      _pendingMountIds: [],
      _matchesFile: matchesFile,
      _rematching: false,
      _rematchAgain: false,
      _scheduleRematch: () => undefined,
      _foldersForAccount: () => [],
      trigger: () => undefined,
    });
    try {
      const pending = store._runRematch();
      if (!resolveQuery) throw new Error('Deferred synthetic database query was not registered.');
      store.setActiveRemoteSourceScope('source-B');
      resolveQuery([
        {
          id: 'fixture-local-message',
          accountId: 'synthetic-account',
          headerMessageId: '<fixture@muse-workbench.test>',
          from: [],
          subject: 'Synthetic message',
          date: new Date('2026-12-30T00:00:00Z'),
        },
      ]);
      await pending;

      expect(store.data().virtualRoots).toEqual([]);
      expect(store.matchRecords()).toEqual([]);
      expect(store.pendingMountIds()).toEqual([]);
      expect(fs.existsSync(matchesFile)).toBe(false);
    } finally {
      findAllSpy.andCallThrough();
      fs.rmSync(matchesFile, { force: true });
    }
  });
});
