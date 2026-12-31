import fs from 'fs';
import path from 'path';
import { CategoryStore } from 'mailspring-exports';
import Config from '../../../src/config';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import { loadProtocolV1SnapshotFromBuffers } from '../../account-sidebar/lib/muse-protocol-v1';
import MuseSnapshotSyncStore from '../lib/muse-snapshot-sync-store';
import { MuseSnapshotFiles } from '../lib/snapshot-sync';

const testEnabled = process.env.MUSE_SNAPSHOT_PRODUCTION_FLOW_TEST === '1';
const owner = 'vandzto-coder';
const repository = 'muse-snapshot-test-';
const branch = 'snapshot';
const accountId = 'synthetic-account-1';
if (testEnabled) {
  jasmine.DEFAULT_TIMEOUT_INTERVAL = 120_000;
  jasmine.getEnv().defaultTimeoutInterval = 120_000;
}

async function waitUntil(predicate: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return predicate();
}

function useProductionConfigPersistence() {
  // Specs normally replace Config persistence with an in-memory fake. The integration run opts
  // back into the production ConfigPersistenceManager so KeyManager and IPC use disk-backed data.
  (Config.prototype as any).getRawValues?.andCallThrough?.();
  (Config.prototype as any).setRawValue?.andCallThrough?.();
  AppEnv.config = new Config();
  const filePath = path.join(AppEnv.getConfigDirPath(), 'config.json');
  const settings = JSON.parse(fs.readFileSync(filePath, 'utf8'))['*'];
  AppEnv.config.updateSettings(settings);
}

function readAcceptedSnapshot() {
  const cacheFile = path.join(AppEnv.getConfigDirPath(), 'muse', 'protocol-v1-cache.json');
  const envelope = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  const expectedFiles = [...MuseSnapshotFiles].sort();
  const actualFiles = Object.keys(envelope.files || {}).sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error('production-cache-file-set-mismatch');
  }
  const buffers = Object.fromEntries(
    MuseSnapshotFiles.map((filename) => [filename, Buffer.from(envelope.files[filename], 'base64')])
  ) as Record<(typeof MuseSnapshotFiles)[number], Buffer>;
  return {
    envelope,
    snapshot: loadProtocolV1SnapshotFromBuffers(buffers),
  };
}

describe('production GitHub snapshot flow (isolated live test repository)', () => {
  it('saves a real PAT, auto-polls through production IPC, validates and commits five files, then renders the virtual tree', async () => {
    if (!testEnabled) return;

    // The global Mailspring spec harness freezes timers and requires advanceClock(). This live
    // integration test intentionally exercises the production scheduler and HTTP timeout path,
    // so restore the native timers for this one isolated Electron process.
    jasmine.unspy(window, 'setTimeout');
    jasmine.unspy(window, 'clearTimeout');

    const report: Record<string, unknown> = {
      repository: `${owner}/${repository}`,
      branch,
      credentialSaveReadback: false,
      automaticPollAccepted: false,
      fiveFileCacheCommit: false,
      protocolValidation: false,
      databaseMatchStateCommit: false,
      virtualDirectoryRender: false,
      automaticSecondPoll: false,
    };
    const reportPath = process.env.MUSE_SNAPSHOT_PRODUCTION_FLOW_REPORT;
    const writeProgress = () => {
      if (reportPath) fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    };
    let stage = 'config-load';
    const originalCategoryMethod = CategoryStore.categories;
    const settings = {
      ...MuseSnapshotSyncStore.settings(),
      enabled: true,
      owner,
      repository,
      branch,
      workStart: '00:00',
      workEnd: '23:59',
      workDays: [0, 1, 2, 3, 4, 5, 6],
      workIntervalSeconds: 15,
      offHoursIntervalSeconds: 15,
    };
    report.stage = stage;
    writeProgress();

    try {
      useProductionConfigPersistence();
      report.configDirMatchesIsolatedProfile =
        path.resolve(AppEnv.getConfigDirPath()) ===
        path.resolve(process.env.MUSE_WORKBENCH_TEST_PROFILE || '');
      report.stage = stage;
      writeProgress();

      spyOn(CategoryStore, 'categories').andCallFake((requestedAccountId?: string) =>
        (MuseVirtualDirectoryStore.boundSnapshot()?.snapshot.directories || [])
          .filter((directory) => directory.parent_id === null)
          .map((root, index) => ({
            id: `muse-flow-folder-${index}`,
            accountId: requestedAccountId || accountId,
            path: root.mount?.path || `muse-flow-role-${index}`,
            role: root.mount?.role,
          }))
      );

      stage = 'keymanager-read-existing';
      let token: string | undefined;
      const savedAtLaunch = await MuseSnapshotSyncStore.hasSavedToken();
      report.credentialSavedAtLaunch = savedAtLaunch;
      report.stage = stage;
      writeProgress();
      if (!savedAtLaunch) {
        stage = 'pat-file-read';
        report.stage = stage;
        writeProgress();
        const patFilePath = process.env.MUSE_SNAPSHOT_PRODUCTION_FLOW_PAT_FILE;
        if (!patFilePath || !path.isAbsolute(patFilePath)) {
          throw new Error('production-pat-file-path-required');
        }
        const bytes = fs.readFileSync(patFilePath);
        token = bytes
          .toString('utf8')
          .replace(/^\uFEFF/, '')
          .trim();
        bytes.fill(0);
        // eslint-disable-next-line no-control-regex
        if (!token || /[\r\n\u0000-\u001f\u007f]/.test(token)) {
          token = '';
          throw new Error('production-pat-file-format-invalid');
        }
      }

      stage = 'production-keymanager-save';
      report.stage = stage;
      writeProgress();
      await MuseSnapshotSyncStore.saveConfiguration(settings, token);
      token = '';
      if (!(await MuseSnapshotSyncStore.hasSavedToken())) {
        throw new Error('production-keymanager-save-verification-failed');
      }
      report.credentialSaveReadback = true;
      report.stage = 'keymanager-save-verified';
      writeProgress();

      stage = 'automatic-first-poll';
      const savedSettings = MuseSnapshotSyncStore.settings();
      report.savedSyncEnabled = savedSettings.enabled;
      report.savedSyncTargetValid =
        savedSettings.owner === owner &&
        savedSettings.repository === repository &&
        savedSettings.branch === branch;
      report.stage = stage;
      writeProgress();
      MuseSnapshotSyncStore.start();
      report.storeStarted = Boolean((MuseSnapshotSyncStore as any)._started);
      report.pollTimerScheduled = Boolean((MuseSnapshotSyncStore as any)._timer);
      writeProgress();
      const firstPollAccepted = await waitUntil(() => {
        const currentStatus = MuseSnapshotSyncStore.status();
        const observed = `${currentStatus.kind}:${currentStatus.detailCode || ''}`;
        if (report.lastObservedStatus !== observed) {
          report.lastObservedStatus = observed;
          writeProgress();
        }
        return currentStatus.kind === 'normal';
      }, 60_000);
      if (!firstPollAccepted) {
        report.lastObservedStatus = MuseSnapshotSyncStore.status().kind;
        report.lastObservedDetailCode = MuseSnapshotSyncStore.status().detailCode;
        writeProgress();
        throw new Error(
          `production-first-poll-${MuseSnapshotSyncStore.status().detailCode || 'failed'}`
        );
      }
      const firstPollAt = MuseSnapshotSyncStore.status().lastSuccessfulPollAt;
      report.automaticPollAccepted = true;
      report.stage = 'automatic-first-poll-complete';
      writeProgress();

      stage = 'protocol-cache-validation';
      const accepted = readAcceptedSnapshot();
      if (accepted.snapshot.manifest.mailbox_key !== 'synthetic-e2e') {
        throw new Error('production-mailbox-binding-mismatch');
      }
      report.fiveFileCacheCommit = true;
      report.protocolValidation = true;
      report.revision = accepted.snapshot.manifest.revision;
      report.commitSha =
        (AppEnv.config.get('muse-workbench.snapshot-sync.state') as any)?.acceptedCommitSha || null;
      report.snapshotFileCount = MuseSnapshotFiles.length;
      report.stage = stage;
      writeProgress();

      stage = 'local-match-state-commit';
      const rematchComplete = await waitUntil(
        () => MuseVirtualDirectoryStore.matchesCurrentSnapshot(),
        20_000
      );
      if (!rematchComplete) {
        throw new Error(`production-rematch-${MuseVirtualDirectoryStore.matchPersistenceStatus()}`);
      }
      const matchStateFile = path.join(
        AppEnv.getConfigDirPath(),
        'muse',
        'protocol-v1-match-state.json'
      );
      const matchState = JSON.parse(fs.readFileSync(matchStateFile, 'utf8'));
      if (
        matchState.account_id !== accountId ||
        matchState.source_scope_key !== accepted.envelope.sourceScopeKey ||
        matchState.snapshot_digest !== accepted.snapshot.snapshotDigest
      ) {
        throw new Error('production-match-state-commit-mismatch');
      }
      report.databaseMatchStateCommit = true;
      report.stage = stage;
      writeProgress();

      stage = 'virtual-directory-render';
      const tree = MuseVirtualDirectoryStore.data().virtualRoots;
      const countVisibleNodes = (nodes: typeof tree): number =>
        nodes.reduce((total, node) => total + 1 + countVisibleNodes(node.children || []), 0);
      const visibleNodes = countVisibleNodes(tree);
      const expectedVisibleNodes = accepted.snapshot.directories.filter(
        (directory) => directory.render !== 'anchor'
      ).length;
      const pendingCount = MuseVirtualDirectoryStore.pendingMountIds().length;
      if (visibleNodes !== expectedVisibleNodes || visibleNodes === 0 || pendingCount !== 0) {
        throw new Error('production-virtual-directory-render-mismatch');
      }
      report.virtualDirectoryRender = true;
      report.visibleVirtualDirectories = visibleNodes;
      report.pendingMountCount = pendingCount;
      report.stage = stage;
      writeProgress();

      stage = 'automatic-repeat-poll';
      const repeatPollCompleted = await waitUntil(() => {
        const latest = MuseSnapshotSyncStore.status().lastSuccessfulPollAt;
        return typeof latest === 'number' && latest > (firstPollAt || 0);
      }, 30_000);
      if (!repeatPollCompleted) throw new Error('production-automatic-repeat-poll-timeout');
      report.automaticSecondPoll = true;
      report.secondPollAt = MuseSnapshotSyncStore.status().lastSuccessfulPollAt;
      report.finalStatus = MuseSnapshotSyncStore.status().kind;
      report.finalDetailCode = MuseSnapshotSyncStore.status().detailCode;
      report.stage = 'complete';
      writeProgress();
    } catch {
      report.failure = `${stage}-failed`;
      throw new Error(`production-flow-${report.failure}`);
    } finally {
      MuseSnapshotSyncStore.stop();
      if (CategoryStore.categories !== originalCategoryMethod) {
        (CategoryStore as any).categories = originalCategoryMethod;
      }
      const reportPath = process.env.MUSE_SNAPSHOT_PRODUCTION_FLOW_REPORT;
      if (reportPath) fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }
  });
});
