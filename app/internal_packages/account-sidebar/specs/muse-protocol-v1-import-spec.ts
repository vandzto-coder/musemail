import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MuseVirtualDirectoryStore } from '../lib/muse-virtual-directory-store';

const SNAPSHOT_FILES = [
  'manifest.json',
  'directories.json',
  'customers.json',
  'projects.json',
  'mail_links.json',
];

function fixtureRoot() {
  return path.join(
    AppEnv.getLoadSettings().resourcePath,
    'internal_packages',
    'account-sidebar',
    'fixtures',
    'protocol-v1'
  );
}

function sha256(buffer: Buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

describe('Muse protocol v1 local import store', () => {
  it('atomically caches a validated remote snapshot and restores it after a new store instance', () => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-protocol-remote-cache-'));
    const museDirectory = path.join(configDirectory, 'muse');
    fs.mkdirSync(museDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(museDirectory, 'protocol-v1-binding.json'),
      JSON.stringify({ mailbox_key: 'demo', account_id: 'synthetic-account' })
    );
    const files = Object.fromEntries(
      SNAPSHOT_FILES.map((filename) => [
        filename,
        fs.readFileSync(path.join(fixtureRoot(), filename)),
      ])
    );
    const originalSavedState = AppEnv.savedState.sidebarKeysCollapsed;
    AppEnv.savedState.sidebarKeysCollapsed = { ...(originalSavedState || {}) };
    const store = new MuseVirtualDirectoryStore(configDirectory);
    let restored: MuseVirtualDirectoryStore | null = null;
    try {
      expect(store.acceptRemoteSnapshotBuffers(files)).toBe('accept');
      expect(store.protocolSnapshotRevision()).toBe(1);
      expect(fs.existsSync(path.join(museDirectory, 'protocol-v1-cache.json'))).toBe(true);
      restored = new MuseVirtualDirectoryStore(configDirectory);
      expect(restored.protocolSnapshotRevision()).toBe(1);
    } finally {
      store.dispose();
      restored?.dispose();
      AppEnv.savedState.sidebarKeysCollapsed = originalSavedState;
      fs.rmSync(configDirectory, { recursive: true, force: true });
    }
  });

  it('isolates a remote cache by source scope and permits a new source revision baseline', () => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-protocol-source-scope-'));
    const museDirectory = path.join(configDirectory, 'muse');
    fs.mkdirSync(museDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(museDirectory, 'protocol-v1-binding.json'),
      JSON.stringify({ mailbox_key: 'demo', account_id: 'synthetic-account' })
    );
    const files = Object.fromEntries(
      SNAPSHOT_FILES.map((filename) => [
        filename,
        fs.readFileSync(path.join(fixtureRoot(), filename)),
      ])
    );
    const originalSavedState = AppEnv.savedState.sidebarKeysCollapsed;
    AppEnv.savedState.sidebarKeysCollapsed = { ...(originalSavedState || {}) };
    const store = new MuseVirtualDirectoryStore(configDirectory);
    try {
      store.setActiveRemoteSourceScope('source-A');
      expect(store.acceptRemoteSnapshotBuffers(files, { sourceScopeKey: 'source-A' })).toBe(
        'accept'
      );
      expect(store.sourceScopeKey()).toBe('source-A');
      store.setActiveRemoteSourceScope('source-B');
      expect(store.boundSnapshot()).toBe(null);
      expect(store.protocolSnapshotRevision()).toBe(null);
      let sourceScopeError: any = null;
      try {
        store.acceptRemoteSnapshotBuffers(files, {
          sourceScopeKey: 'source-A',
          replaceExisting: true,
        });
      } catch (error) {
        sourceScopeError = error;
      }
      expect(sourceScopeError?.stageCode).toBe('snapshot-cache-source-scope-changed');

      expect(
        store.acceptRemoteSnapshotBuffers(files, {
          sourceScopeKey: 'source-B',
          replaceExisting: true,
        })
      ).toBe('accept');
      expect(store.boundSnapshot()?.snapshot.manifest.revision).toBe(1);
      expect(store.sourceScopeKey()).toBe('source-B');
    } finally {
      store.dispose();
      AppEnv.savedState.sidebarKeysCollapsed = originalSavedState;
      fs.rmSync(configDirectory, { recursive: true, force: true });
    }
  });

  it('keeps the last valid snapshot, refreshes later revisions, and migrates selected directory state', () => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-protocol-import-'));
    const snapshotDirectory = path.join(configDirectory, 'muse', 'protocol-v1');
    fs.mkdirSync(snapshotDirectory, { recursive: true });
    for (const filename of SNAPSHOT_FILES) {
      fs.copyFileSync(path.join(fixtureRoot(), filename), path.join(snapshotDirectory, filename));
    }
    fs.writeFileSync(
      path.join(configDirectory, 'muse', 'protocol-v1-binding.json'),
      JSON.stringify({ mailbox_key: 'demo', account_id: 'synthetic-account' })
    );

    const originalSavedState = AppEnv.savedState.sidebarKeysCollapsed;
    AppEnv.savedState.sidebarKeysCollapsed = { ...(originalSavedState || {}) };
    const store = new MuseVirtualDirectoryStore(configDirectory);
    store.dispose();
    try {
      expect(store.protocolSnapshotRevision()).toBe(1);
      const originalMailLinks = fs.readFileSync(path.join(snapshotDirectory, 'mail_links.json'));
      fs.appendFileSync(path.join(snapshotDirectory, 'mail_links.json'), '\n');
      store.reload();
      expect(store.protocolSnapshotRevision()).toBe(1);

      fs.writeFileSync(path.join(snapshotDirectory, 'mail_links.json'), originalMailLinks);
      const directories = JSON.parse(
        fs.readFileSync(path.join(snapshotDirectory, 'directories.json'), 'utf8')
      );
      directories.dir_aliases = [
        {
          from_dir_id: 'dir_renamed_alpha',
          to_dir_id: 'dir_proj_alpha_7inch',
          merged_at: '2026-12-28T10:00:00Z',
        },
      ];
      const directoryBytes = Buffer.from(JSON.stringify(directories, null, 2), 'utf8');
      fs.writeFileSync(path.join(snapshotDirectory, 'directories.json'), directoryBytes);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(snapshotDirectory, 'manifest.json'), 'utf8')
      );
      manifest.revision = 2;
      manifest.files['directories.json'] = {
        bytes: directoryBytes.byteLength,
        sha256: sha256(directoryBytes),
      };
      fs.writeFileSync(
        path.join(snapshotDirectory, 'manifest.json'),
        JSON.stringify(manifest, null, 2)
      );

      const oldKey = 'muse-virtual-synthetic-account-dir_renamed_alpha';
      const newKey = 'muse-virtual-synthetic-account-dir_proj_alpha_7inch';
      AppEnv.savedState.sidebarKeysCollapsed[oldKey] = true;
      store.reload();
      expect(store.protocolSnapshotRevision()).toBe(2);
      expect(store.canonicalDirectoryId('dir_renamed_alpha')).toBe('dir_proj_alpha_7inch');
      expect(AppEnv.savedState.sidebarKeysCollapsed[newKey]).toBe(true);
    } finally {
      store.dispose();
      AppEnv.savedState.sidebarKeysCollapsed = originalSavedState;
      fs.rmSync(configDirectory, { recursive: true, force: true });
    }
  });
});
