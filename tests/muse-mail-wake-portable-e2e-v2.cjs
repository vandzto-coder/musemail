'use strict';

// Isolated end-to-end test for the third-round portable Muse Workbench build.
// The only API endpoint is a loopback mock serving the checked-in synthetic revision fixtures.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright');

const repoRoot = path.resolve(__dirname, '..');
const artifactRoot = path.join(repoRoot, 'artifacts', 'MuseWorkbench-mail-wake-e2e-v2');
const prepRoot = path.join(repoRoot, 'tests', 'fixtures', 'muse-mail-wake-e2e-v2');
const outputRoot = path.join(artifactRoot, 'results');
const screenshotRoot = path.join(artifactRoot, 'visual-acceptance');
const executablePath = process.env.MUSE_WORKBENCH_E2E_EXECUTABLE || path.join(
  repoRoot,
  'artifacts',
  'MuseWorkbench-mail-wake-e2e-v2',
  'MuseWorkbench-win32-x64',
  'MuseWorkbench.exe'
);
const accountId = 'synthetic-account-1';
const mailboxKey = 'synthetic-e2e';

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(read, predicate, label, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  let value;
  while (Date.now() < until) {
    value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}; last value: ${JSON.stringify(value)}`);
}

function shaForRevision(revision) {
  return revision.toString(16).padStart(40, '0');
}

function gitBlobSha(bytes) {
  return crypto
    .createHash('sha1')
    .update(Buffer.from(`blob ${bytes.length}\0`, 'utf8'))
    .update(bytes)
    .digest('hex');
}

function readSequence() {
  const descriptor = JSON.parse(fs.readFileSync(path.join(prepRoot, 'data', 'sequence.json'), 'utf8'));
  const snapshots = new Map();
  for (const step of descriptor.steps) {
    const folder = path.resolve(prepRoot, step.dir);
    const files = {};
    for (const name of [
      'manifest.json',
      'directories.json',
      'mail_links.json',
      'projects.json',
      'customers.json',
    ]) {
      files[name] = fs.readFileSync(path.join(folder, name));
    }
    snapshots.set(step.revision, files);
  }
  return { descriptor, snapshots };
}

async function main() {
  ensure(fs.existsSync(executablePath), `Portable executable missing: ${executablePath}`);
  fs.mkdirSync(outputRoot, { recursive: true });
  fs.mkdirSync(screenshotRoot, { recursive: true });
  try {
    fs.unlinkSync(path.join(screenshotRoot, 'portable-failure-ui-state.png'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { descriptor, snapshots } = readSequence();
  const sequenceActual = [];
  const visibleRowsActual = [];
  const requests = [];
  let branchRevision = 1;
  let failManifestRevision8Once = true;
  let raceAdvancedAtRevision6 = false;
  let releaseRevision7AfterRace = false;
  const branchSha = new Map([...snapshots.keys()].map((revision) => [revision, shaForRevision(revision)]));

  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const origin = request.headers.origin || '*';
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Accept, If-None-Match, X-GitHub-Api-Version'
    );
    response.setHeader('Access-Control-Expose-Headers', 'ETag, Retry-After, X-RateLimit-Remaining');
    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }

    const route = url.pathname;
    if (route === '/__test/advance') {
      const next = Number(url.searchParams.get('revision'));
      if (!Number.isSafeInteger(next) || next < branchRevision || next > 12) {
        response.statusCode = 400;
        response.end('{"error":"invalid revision advance"}');
        return;
      }
      branchRevision = next;
      response.statusCode = 204;
      response.end();
      return;
    }
    const ifNoneMatch = request.headers['if-none-match'] || null;
    const entry = {
      at: new Date().toISOString(),
      method: request.method,
      route,
      ref: url.searchParams.get('ref'),
      ifNoneMatch,
      status: null,
      revision: null,
    };
    requests.push(entry);

    if (route.endsWith('/commits/snapshot')) {
      const current =
        raceAdvancedAtRevision6 && branchRevision === 7 && !releaseRevision7AfterRace
          ? 6
          : branchRevision;
      const etag = `"branch-${current}"`;
      entry.revision = current;
      response.setHeader('ETag', etag);
      if (ifNoneMatch === etag) {
        entry.status = 304;
        response.statusCode = 304;
        response.end();
        return;
      }
      entry.status = 200;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ sha: branchSha.get(current) }));
      // The branch advances after the resolver returned rev-006. Contents for this poll must
      // still be read at rev-006's immutable SHA; the next scheduled poll sees rev-007.
      if (current === 6 && !raceAdvancedAtRevision6) {
        raceAdvancedAtRevision6 = true;
        branchRevision = 7;
      }
      return;
    }

    const match = route.match(/\/contents\/([^/]+)$/);
    if (!match) {
      entry.status = 404;
      response.statusCode = 404;
      response.end('{}');
      return;
    }
    const filename = decodeURIComponent(match[1]);
    const revision = [...branchSha.entries()].find(([, sha]) => sha === url.searchParams.get('ref'))?.[0];
    entry.revision = revision || null;
    if (!revision || !snapshots.has(revision) || !snapshots.get(revision)[filename]) {
      entry.status = 404;
      response.statusCode = 404;
      response.end('{}');
      return;
    }

    const etag = `"${branchSha.get(revision)}-${filename}"`;
    if (filename === 'manifest.json' && ifNoneMatch === etag) {
      entry.status = 304;
      response.setHeader('ETag', etag);
      response.statusCode = 304;
      response.end();
      return;
    }

    if (filename === 'manifest.json' && revision === 8 && failManifestRevision8Once) {
      failManifestRevision8Once = false;
      entry.status = 503;
      response.statusCode = 503;
      response.end('{"message":"synthetic one-shot outage"}');
      return;
    }

    const bytes = snapshots.get(revision)[filename];
    entry.status = 200;
    response.setHeader('ETag', etag);
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        path: filename,
        sha: gitBlobSha(bytes),
        encoding: 'base64',
        content: bytes.toString('base64'),
      })
    );
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const apiBaseUrl = `http://127.0.0.1:${address.port}`;

  const profileDir = fs.mkdtempSync(path.join(repoRoot, 'tmp', 'muse-mail-wake-v2-portable-'));
  const profileTempDir = path.join(profileDir, 'temp');
  fs.mkdirSync(profileTempDir, { recursive: true });
  const museDir = path.join(profileDir, 'muse');
  fs.mkdirSync(museDir, { recursive: true });
  fs.writeFileSync(
    path.join(museDir, 'protocol-v1-binding.json'),
    JSON.stringify({ mailbox_key: mailboxKey, account_id: accountId }, null, 2)
  );
  const account = {
    id: accountId,
    metadata: [],
    name: 'Synthetic Wake E2E',
    provider: 'imap',
    emailAddress: 'rahm.fan@cdtech.example',
    settings: {
      imap_host: '127.0.0.1',
      imap_port: 1,
      imap_username: 'synthetic-only',
      imap_security: 'none',
      imap_allow_insecure_ssl: false,
      smtp_host: '127.0.0.1',
      smtp_port: 1,
      smtp_username: 'synthetic-only',
      smtp_security: 'none',
      smtp_allow_insecure_ssl: false,
      container_folder: '',
    },
    label: '合成联调邮箱',
    autoaddress: { type: 'bcc', value: '' },
    aliases: [],
    syncState: 'invalid',
    authedAt: 0,
    color: '',
    __cls: 'Account',
  };
  fs.writeFileSync(
    path.join(profileDir, 'config.json'),
    JSON.stringify(
      {
        '*': {
          env: 'production',
          core: {
            themes: ['ui-light'],
            workspace: { mode: 'split', interfaceZoom: 1 },
            keymapTemplate: 'Gmail',
            whatsNew: { seen: '2.0' },
            tutorial: { seen: ['ActivityListButton', 'CalendarNavRailItem', 'ViewsHomeNavRailItem'] },
          },
          accounts: [account],
          accountsVersion: 2,
          containerFolderDefault: '',
        },
      },
      null,
      2
    )
  );

  let app;
  let mainWindow;
  let composerPage;
  let readerScrollTop = null;
  let readerAnchorTop = null;
  try {
    const profileEnv = {
      ...process.env,
      PLAYWRIGHT: '1',
      MUSE_WORKBENCH: '1',
      MUSE_WORKBENCH_TEST_DISABLE_MAILSYNC: '1',
      APPDATA: path.join(profileDir, 'Roaming'),
      LOCALAPPDATA: path.join(profileDir, 'Local'),
      TEMP: profileTempDir,
      TMP: profileTempDir,
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      NO_PROXY: '127.0.0.1,localhost',
    };
    fs.mkdirSync(profileEnv.APPDATA, { recursive: true });
    fs.mkdirSync(profileEnv.LOCALAPPDATA, { recursive: true });
    app = await electron.launch({
      executablePath,
      args: [
        '--headless',
        '--disable-gpu',
        '--disable-background-networking',
        '--disable-component-update',
        '--no-first-run',
        `--config-dir-path=${profileDir}`,
      ],
      env: profileEnv,
      timeout: 45_000,
    });
    const recordPage = (page) => {
      page.on('console', (message) => console.log('[portable-renderer]', message.type(), message.text()));
      page.on('pageerror', (error) => console.log('[portable-pageerror]', error.stack || error));
      page.on('dialog', (dialog) => dialog.dismiss().catch(() => undefined));
      page.on('close', () => console.log('[portable-page-closed]', page.url()));
    };
    app.on('window', recordPage);
    app.windows().forEach(recordPage);

    await waitFor(
      () => Promise.resolve(app.windows()),
      (pages) => {
        mainWindow = pages.find((page) => {
          try {
            const raw = new URL(page.url()).searchParams.get('loadSettings');
            const settings = raw ? JSON.parse(decodeURIComponent(raw)) : {};
            return settings.windowType === 'default';
          } catch {
            return false;
          }
        });
        return Boolean(mainWindow);
      },
      'portable default window'
    );
    mainWindow.setDefaultTimeout(5_000);
    await mainWindow.setViewportSize({ width: 1536, height: 816 });

    await waitFor(
      () => mainWindow.evaluate(() => Boolean(window.AppEnv?.packages)),
      Boolean,
      'portable renderer package manager',
      15_000
    );
    await waitFor(
      () => mainWindow.evaluate(() => window.AppEnv.packages.isPackageActive('muse-workbench-ui')),
      Boolean,
      'automatic Muse Workbench package activation',
      10_000
    );
    const resourcePath = path.join(path.dirname(executablePath), 'resources', 'app.asar');
    const setup = await mainWindow.evaluate(
      ({ resource, apiBase, accountKey, boxKey }) => {
        const path = require('path');
        const appModules = path.join(resource, 'internal_packages');
        const syncModule = require(path.join(appModules, 'muse-workbench/lib/snapshot-sync.js'));
        const clientModule = require(
          path.join(appModules, 'muse-workbench/lib/github-snapshot-client.js')
        );
        const syncStore = require(
          path.join(appModules, 'muse-workbench/lib/muse-snapshot-sync-store.js')
        ).default;
        const virtualStore = require(
          path.join(appModules, 'account-sidebar/lib/muse-virtual-directory-store.js')
        ).default;
        const rowModule = require(path.join(appModules, 'thread-list/lib/thread-list-data-source.js'));
        const threadListStore = require(
          path.join(appModules, 'thread-list/lib/thread-list-store.js')
        ).default;
        const workbenchData = require(
          path.join(appModules, 'muse-workbench/lib/workbench-data.js')
        );
        const m = window.$m;
        let applicationGlobal = null;
        try {
          applicationGlobal = require('@electron/remote').getGlobal('application');
        } catch {}
        const account = m.AccountStore.accountForId(accountKey);
        if (!account) throw new Error('Synthetic Account did not load from the isolated profile.');
        account.syncState = 'invalid';
        account.syncError = null;

        const inbox = new m.Folder({
          id: 'wake-e2e-inbox', accountId: accountKey, role: 'inbox', path: 'INBOX', localStatus: {},
        });
        const sent = new m.Folder({
          id: 'wake-e2e-sent', accountId: accountKey, role: 'sent', path: 'Sent', localStatus: {},
        });
        const archive = new m.Folder({
          id: 'wake-e2e-archive', accountId: accountKey, role: 'user', path: 'Archive', localStatus: {},
        });
        m.CategoryStore._categoryCache[accountKey] = Object.fromEntries(
          [inbox, sent, archive].map((folder) => [folder.id, folder])
        );
        m.CategoryStore._standardCategories[accountKey] = [inbox, sent];
        m.CategoryStore._userCategories[accountKey] = [archive];
        m.CategoryStore.trigger();
        m.AccountStore.trigger();
        m.FolderSyncProgressStore._statesByAccount[accountKey] = {
          INBOX: { busy: false, scanProgress: 1, bodyProgress: 1 },
        };
        m.FolderSyncProgressStore.trigger();
        m.OnlineStatusStore._offlineProcesses = {};
        m.OnlineStatusStore.trigger();
        window.AppEnv.savedState.sidebarAccountIds = [accountKey];

        const self = new m.Contact({
          accountId: accountKey, name: 'Synthetic User', email: 'rahm.fan@cdtech.example',
        });
        const makeMessage = (spec) => {
          const fromEmail = spec.direction === 'out' ? self.email : spec.from;
          const sender = spec.direction === 'out'
            ? self
            : new m.Contact({ accountId: accountKey, name: 'Synthetic Sender', email: fromEmail });
          const folders = {};
          for (const folderName of spec.folders) {
            const folder = folderName === 'Sent' ? sent : folderName === 'Archive' ? archive : inbox;
            folders[folder.id] = spec.unread ? 1 : 0;
          }
          const message = new m.Message({
            id: spec.id,
            headerMessageId: spec.headerMessageId,
            threadId: `wake-e2e-thread-${spec.id}`,
            accountId: spec.accountId || accountKey,
            from: [sender],
            to: [self],
            cc: [], bcc: [], replyTo: [],
            subject: spec.subject,
            snippet: `Synthetic preview for ${spec.id}`,
            body: `<p>Synthetic E2E message ${spec.id}</p>${'<p>Reader preservation fixture.</p>'.repeat(34)}`,
            date: new Date(spec.date),
            files: [],
            draft: false,
            unread: Boolean(spec.unread),
            starred: false,
            folders,
          });
          return message;
        };
        const messages = [
          makeMessage({
            id: 'loc-e01', headerMessageId: '<synthetic-e01@Example.INVALID>',
            from: 'sender-a@example.invalid', subject: 'Synthetic inquiry E01 7 inch LCD',
            date: '2026-12-30T01:00:00Z', direction: 'in', folders: ['INBOX', 'Archive'], unread: true,
          }),
          makeMessage({
            id: 'loc-e03', headerMessageId: '<synthetic-e03@example.invalid>',
            from: 'rahm.fan@cdtech.example', subject: 'Synthetic quotation E03',
            date: '2026-12-30T02:00:00Z', direction: 'out', folders: ['Sent'], unread: false,
          }),
          makeMessage({
            id: 'loc-cand', headerMessageId: '<synthetic-cand-local@example.invalid>',
            from: 'sender-b@example.invalid', subject: 'Synthetic candidate subject',
            date: '2026-12-30T03:05:00Z', direction: 'in', folders: ['INBOX'], unread: false,
          }),
          makeMessage({
            id: 'loc-amb-1', headerMessageId: '<synthetic-amb@example.invalid>',
            from: 'sender-c@example.invalid', subject: 'Synthetic ambiguous',
            date: '2026-12-30T04:00:00Z', direction: 'in', folders: ['INBOX'], unread: false,
          }),
          makeMessage({
            id: 'loc-amb-2', headerMessageId: '<synthetic-amb@example.invalid>',
            from: 'sender-c@example.invalid', subject: 'Synthetic ambiguous',
            date: '2026-12-30T04:00:00Z', direction: 'in', folders: ['Archive'], unread: false,
          }),
          makeMessage({
            id: 'loc-conf', headerMessageId: '<synthetic-conf@example.invalid>',
            from: 'wrong-sender@example.invalid', subject: 'Synthetic conflict',
            date: '2026-12-30T05:00:00Z', direction: 'in', folders: ['INBOX'], unread: false,
          }),
          makeMessage({
            id: 'loc-other-acct', accountId: 'synthetic-account-2',
            headerMessageId: '<synthetic-e02@example.invalid>',
            from: 'sender-a@example.invalid', subject: 'Re: Synthetic inquiry E01 7 inch LCD',
            date: '2026-12-30T01:20:00Z', direction: 'in', folders: ['INBOX'], unread: false,
          }),
        ];
        const db = m.DatabaseStore;
        const originalFindAll = db.findAll.bind(db);
        db.findAll = function (Model, query) {
          if (Model === m.Message) {
            const selected = messages.filter(
              (message) => !query?.accountId || message.accountId === query.accountId
            );
            const result = {
              background: async () => selected,
              where: () => result,
              include: () => result,
              limit: async () => selected,
              then: (resolve, reject) => Promise.resolve(selected).then(resolve, reject),
            };
            return result;
          }
          return originalFindAll(Model, query);
        };

        const threadsByMessage = new Map();
        const nativeRows = [];
        for (const message of messages.filter((item) => item.accountId === accountKey)) {
          const categoryId = Object.keys(message.folders)[0];
          const category = [inbox, sent, archive].find((item) => item.id === categoryId);
          const contacts = [...message.from, ...message.to];
          const thread = new m.Thread({
            id: message.threadId,
            accountId: accountKey,
            subject: message.subject,
            snippet: message.snippet,
            unread: message.unread,
            starred: false,
            attachmentCount: 0,
            firstMessageTimestamp: message.date,
            lastMessageReceivedTimestamp: message.date,
            lastMessageSentTimestamp: message.date,
            participants: contacts,
            categories: [category],
            inAllMail: true,
          });
          thread.__messages = [message];
          threadsByMessage.set(message.id, thread);
          nativeRows.push(thread);
        }

        const findDirectory = (id) => {
          const visit = (nodes) => {
            for (const node of nodes) {
              if (node.id === id) return node;
              const child = visit(node.children || []);
              if (child) return child;
            }
            return null;
          };
          for (const root of virtualStore.data().virtualRoots) {
            const found = visit([root]);
            if (found) return { node: found, root };
          }
          return null;
        };
        const kit = require('mailspring-component-kit');
        const createRows = (directoryId) => {
          const found = findDirectory(directoryId);
          const ids = found ? virtualStore.resolve(found.node.museMailIds || []).messageIds : [];
          return ids
            .map((id) => messages.find((message) => message.id === id && message.accountId === accountKey))
            .filter(Boolean)
            .map((message) =>
              rowModule.createVirtualMessageRow(threadsByMessage.get(message.id), message, directoryId)
            );
        };
        threadListStore._createFilteredDataSource = async (perspective, filter) => {
          let rows = perspective?.virtualFolderId
            ? createRows(perspective.virtualFolderId)
            : nativeRows;
          if (filter === 'unread') rows = rows.filter((row) => row.unread);
          const dataSource = new kit.ListTabular.DataSource.DumbArrayDataSource();
          dataSource.setItems(rows);
          return dataSource;
        };
        const installRows = (rows) => {
          threadListStore._dataSourceUnlisten?.();
          threadListStore._dataSource?.cleanup();
          const dataSource = new kit.ListTabular.DataSource.DumbArrayDataSource();
          dataSource.setItems(rows);
          threadListStore._dataSource = dataSource;
          threadListStore._dataSourceUnlisten = dataSource.listen(
            threadListStore._onDataChanged,
            threadListStore
          );
          threadListStore.trigger(threadListStore);
        };
        const inboxPerspective = m.MailboxPerspective.forInbox([accountKey]);
        m.FocusedPerspectiveStore._current = inboxPerspective;
        m.FocusedPerspectiveStore._initialized = true;
        m.FocusedPerspectiveStore.trigger();
        threadListStore._listFilter = 'all';
        installRows(nativeRows);
        const messageStore = m.MessageStore;
        messageStore._markAsRead = () => undefined;

        syncStore.stop();
        syncStore._virtualStoreUnsubscribe = null;
        const settings = {
          enabled: true,
          owner: 'synthetic-owner',
          repository: 'synthetic-repo',
          branch: 'snapshot',
          workStart: '00:00',
          workEnd: '23:59',
          workDays: [0, 1, 2, 3, 4, 5, 6],
          workIntervalSeconds: 1,
          offHoursIntervalSeconds: 1,
          timeoutSeconds: 5,
        };
        const scope = syncModule.snapshotSyncScopeKey(
          settings,
          boxKey,
          accountKey,
          'synthetic-token-epoch'
        );
        const revisionScope = syncModule.snapshotSyncRevisionScopeKey(settings, boxKey, accountKey);
        virtualStore.setActiveRemoteSourceScope(scope);
        const localFetch = (url, init) => new Promise((resolve, reject) => {
          console.log('[portable-mock-fetch]', String(url));
          const http = require('http');
          const parsed = new URL(url);
          const request = http.request({
            hostname: parsed.hostname,
            port: Number(parsed.port),
            path: `${parsed.pathname}${parsed.search}`,
            method: init.method,
            headers: init.headers,
          }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
            response.on('end', () => {
              const headers = {
                get: (name) => {
                  const value = response.headers[name.toLowerCase()];
                  return Array.isArray(value) ? value[0] : value == null ? null : String(value);
                },
              };
              const status = response.statusCode || 500;
              resolve({
                status,
                ok: status >= 200 && status < 300,
                headers,
                text: async () => Buffer.concat(chunks).toString('utf8'),
              });
            });
          });
          request.on('error', reject);
          request.end();
        });
        const coordinator = new syncModule.MuseSnapshotSyncCoordinator({
          api: new clientModule.GitHubSnapshotClient(localFetch, apiBase, 5000),
          cache: {
            current: () => virtualStore.boundSnapshot()?.snapshot || null,
            sourceScopeKey: () => virtualStore.sourceScopeKey(),
            accept: (files, options) =>
              virtualStore.acceptRemoteSnapshotBuffers(files, {
                sourceScopeKey: options?.sourceScopeKey,
                replaceExisting: options?.replaceExisting,
              }),
          },
          state: syncStore._stateStore,
          token: {
            read: async () => 'synthetic-local-only-token',
            write: async () => undefined,
            clear: async () => undefined,
            available: async () => true,
          },
          settings: () => settings,
          scopeKey: () => scope,
          revisionScopeKey: () => revisionScope,
          onStatus: (status) => {
            syncStore._status = status;
            syncStore.trigger();
            (window.__museWakeStatusHistory ||= []).push({
              kind: status.kind,
              revision: status.revision,
              at: Date.now(),
            });
          },
        });
        syncStore._settings = settings;
        syncStore._coordinator = coordinator;
        syncStore._status = coordinator.status();
        syncStore._nextDelay = () => 120;
        window.__museWakeE2e = {
          accountKey,
          mailboxKey: boxKey,
          messages,
          inbox,
          archive,
          sent,
          virtualStore,
          syncStore,
          threadListStore,
          workbenchData,
          visibleVirtualMessageIds: () =>
            (threadListStore.dataSource()?.itemsCurrentlyInViewMatching(() => true) || [])
              .map((item) => item.virtualMessageId)
              .filter(Boolean)
              .sort(),
          virtualRowState: (directoryId) => {
            const found = findDirectory(directoryId);
            const perspective = m.FocusedPerspectiveStore.current();
            return {
              matchRecords: virtualStore.matchRecords().map((item) => ({
                mail_key: item.mail_key,
                status: item.status,
                local_message_id: item.local_message_id || null,
              })),
              nodeMessageIds: found?.node.museMailIds || [],
              resolvedMessageIds: found
                ? virtualStore.resolve(found.node.museMailIds || []).messageIds
                : [],
              perspectiveMessageIds: perspective?.virtualMessageIds || [],
              visibleMessageIds: (threadListStore.dataSource()?.itemsCurrentlyInViewMatching(() => true) || [])
                .map((item) => item.virtualMessageId)
                .filter(Boolean)
                .sort(),
            };
          },
          findDirectory,
          createRows,
          addDelayedE02: () => {
            if (messages.some((message) => message.id === 'loc-e02')) return;
            const sender = new m.Contact({
              accountId: accountKey, name: 'Synthetic Sender', email: 'sender-a@example.invalid',
            });
            const message = new m.Message({
              id: 'loc-e02', headerMessageId: '<synthetic-e02@example.invalid>',
              threadId: 'wake-e2e-thread-loc-e02', accountId: accountKey,
              from: [sender], to: [self], cc: [], bcc: [], replyTo: [],
              subject: 'Re: Synthetic inquiry E01 7 inch LCD',
              snippet: 'Synthetic delayed arrival E02',
              body: '<p>Synthetic delayed arrival E02.</p>',
              date: new Date('2026-12-30T01:20:00Z'), files: [], draft: false,
              unread: false, starred: false, folders: { [inbox.id]: 0 },
            });
            messages.push(message);
            const thread = new m.Thread({
              id: message.threadId, accountId: accountKey, subject: message.subject,
              snippet: message.snippet, unread: false, starred: false, attachmentCount: 0,
              firstMessageTimestamp: message.date, lastMessageReceivedTimestamp: message.date,
              lastMessageSentTimestamp: message.date, participants: [sender, self],
              categories: [inbox], inAllMail: true,
            });
            thread.__messages = [message];
            threadsByMessage.set(message.id, thread);
          },
          selectVirtualDirectory: (id) => {
            const found = findDirectory(id);
            if (!found) throw new Error(`Missing directory ${id}`);
            const resolved = virtualStore.resolve(found.node.museMailIds || []);
            m.Actions.focusMailboxPerspective(
              m.MailboxPerspective.forMuseVirtualDirectory(
                accountKey,
                found.root.realFolderId,
                id,
                found.node.name,
                resolved.messageIds
              )
            );
          },
          snapshotSummary: () => {
            const bound = virtualStore.boundSnapshot();
            if (!bound) return null;
            const keys = bound.snapshot.mail_links.map((item) => item.mail_key).sort();
            const exact = virtualStore.matchRecords()
              .filter((item) => item.status === 'exact')
              .map((item) => item.mail_key).sort();
            const treeIds = [];
            const visit = (nodes) => nodes.forEach((node) => {
              treeIds.push(node.id);
              visit(node.children || []);
            });
            visit(virtualStore.data().virtualRoots);
            return {
              revision: bound.snapshot.manifest.revision,
              counts: bound.snapshot.manifest.counts,
              mailKeys: keys,
              exactMailKeys: exact,
              treeIds,
              pending: virtualStore.pendingMountIds(),
              sourceScope: virtualStore.sourceScopeKey(),
              matchingReady: virtualStore.matchesCurrentSnapshot(),
            };
          },
        };
        const musePackage = window.AppEnv.packages.getPackageNamed('muse-workbench-ui');
        return {
          binding: virtualStore.bindingIdentity(),
          hasMainToolbar: Boolean(document.querySelector('.muse-workbench-toolbar')),
          bodyClass: document.body.className,
          isMainWindow: window.AppEnv.isMainWindow(),
          workbenchExports: Object.keys(m).filter((key) => /package|workbench/i.test(key)).slice(0, 30),
          applicationGlobalKeys: applicationGlobal ? Object.keys(applicationGlobal) : [],
          activePackages: applicationGlobal?.packageManager?.getActivePackages?.().map((item) => item.name) || [],
          availablePackages: applicationGlobal?.packageManager?.getAvailablePackages?.().map((item) => item.name) || [],
          rendererActivePackages: window.AppEnv.packages?.getActivePackages?.().map((item) => item.name) || [],
          rendererAvailablePackages: window.AppEnv.packages?.getAvailablePackages?.().map((item) => item.name) || [],
          musePackage: musePackage ? {
            name: musePackage.name,
            syncInit: musePackage.syncInit,
            windowTypes: musePackage.windowTypes,
            isOptional: musePackage.isOptional(),
            isIdentityRequired: musePackage.isIdentityRequired(),
            isEngineSet: musePackage.isEngineSet(),
            directory: musePackage.directory,
          } : null,
          musePackageActive: window.AppEnv.packages.isPackageActive('muse-workbench-ui'),
          disabledPackages: window.AppEnv.config.get('core.disabledPackages') || [],
          account: account.id,
          rows: nativeRows.length,
        };
      },
      { resource: resourcePath, apiBase: apiBaseUrl, accountKey: accountId, boxKey: mailboxKey }
    );
    console.log('PORTABLE_SETUP', JSON.stringify(setup));
    assert.equal(setup.binding.account_id, accountId);
    assert.equal(setup.binding.mailbox_key, mailboxKey);

    await mainWindow.evaluate(() => window.__museWakeE2e.syncStore.start());
    await waitFor(
      () => Promise.resolve(requests.length),
      (count) => count > 0,
      'first synthetic API request from automatic poll',
      5_000
    );
    console.log(
      'PORTABLE_SYNC_DIAG',
      JSON.stringify({
        requests: requests.length,
        state: await mainWindow.evaluate(() => ({
          started: window.__museWakeE2e.syncStore._started,
          settings: window.__museWakeE2e.syncStore.settings(),
          status: window.__museWakeE2e.syncStore.status(),
          poll: window.__museWakeE2e.syncStore._run ? 'running' : 'idle',
          timer: Boolean(window.__museWakeE2e.syncStore._timer),
        })),
      })
    );
    for (const step of descriptor.steps) {
      await waitFor(
        () => mainWindow.evaluate(() => window.__museWakeE2e.snapshotSummary()),
        (summary) => summary?.revision === step.revision,
        `automatic import revision ${step.revision}`,
        10_000
      );
      await waitFor(
        () => mainWindow.evaluate(() => window.__museWakeE2e.snapshotSummary()),
        (summary) =>
          summary?.matchingReady === true &&
          (summary.exactMailKeys.includes('mk_E01') === true || step.revision === 12),
        `exact mail rematch after revision ${step.revision}`,
        10_000
      );
      const summary = await mainWindow.evaluate(() => window.__museWakeE2e.snapshotSummary());
      console.log(`PORTABLE_REVISION_ACCEPTED ${step.revision}`);
      if (step.revision >= 2 && step.revision <= 5) {
        console.log(
          `PORTABLE_READER_STATE rev=${step.revision} ` +
            JSON.stringify(
              await mainWindow.evaluate(() => ({
                focusedId: window.$m.FocusedContentStore.focused('thread')?.id || null,
                selectedIds: window.$m.MessageStore.items().map((item) => item.id),
                storeMessageId: window.$m.MessageStore._thread?.virtualMessageId || null,
                matchingReady: window.__museWakeE2e.virtualStore.matchesCurrentSnapshot(),
                matches: window.__museWakeE2e.virtualStore.matchRecords(),
                listCount: document.querySelectorAll('.thread-list .list-item').length,
                contextPanelVisible: Boolean(
                  document.querySelector('.muse-context-panel')?.getClientRects().length
                ),
              }))
            )
        );
      }
      const expectedKeys = [...step.mail_keys].sort();
      assert.deepEqual(summary.mailKeys, expectedKeys, `revision ${step.revision} mail_keys`);
      assert.equal(summary.counts.mails, step.counts.mails, `revision ${step.revision} mail count`);
      assert.ok(summary.exactMailKeys.includes('mk_E01'), `revision ${step.revision} keeps E01 exact`);
      assert.deepEqual(summary.pending, [], `revision ${step.revision} has no pending anchors`);
      sequenceActual.push({
        revision: step.revision,
        name: step.name,
        expectedMailCount: step.counts.mails,
        actualMailCount: summary.counts.mails,
        mailKeys: summary.mailKeys,
        exactMailKeys: summary.exactMailKeys,
        treeIds: summary.treeIds,
        pending: summary.pending,
        sourceScope: summary.sourceScope,
      });

      if (step.revision === 3) {
        const beforeArrival = summary.exactMailKeys;
        assert.ok(!beforeArrival.includes('mk_E02'));
        await mainWindow.evaluate(() => {
          window.__museWakeE2e.addDelayedE02();
          return window.__museWakeE2e.virtualStore._runRematch();
        });
        await waitFor(
          () => mainWindow.evaluate(() => window.__museWakeE2e.virtualStore.matchRecords()),
          (records) => records.some((record) => record.mail_key === 'mk_E02' && record.status === 'exact'),
          'delayed E02 exact rematch'
        );
      }

      if (step.revision === 2) {
        await mainWindow.evaluate(() => window.__museWakeE2e.selectVirtualDirectory('dir_a'));
        await waitFor(
          () => mainWindow.locator('.thread-list .list-item').count(),
          (count) => count === 1,
          'E01 mounted in dir_a'
        );
        await mainWindow.locator('.thread-list .list-item').first().click();
        await waitFor(
          () => mainWindow.evaluate(() => ({
            ids: window.$m.MessageStore.items().map((item) => item.id),
            selectedRow: window.$m.FocusedContentStore.focused('thread')?.id || null,
            storeRow: window.$m.MessageStore._thread?.id || null,
            storeMessageId: window.$m.MessageStore._thread?.virtualMessageId || null,
            virtualFolderId: window.$m.FocusedPerspectiveStore.current()?.virtualFolderId || null,
          })),
          (state) => state.ids.length === 1 && state.ids[0] === 'loc-e01',
          'single exact reader message'
        );
        await waitFor(
          () => mainWindow.locator('#message-list').isVisible(),
          Boolean,
          'native MessageList rendering exact synthetic message'
        );
        await mainWindow.screenshot({
          path: path.join(screenshotRoot, 'portable-rev-002-E01-mounted.png'),
          scale: 'css',
        });
        const scrollRegion = mainWindow.locator('#message-list .messages-wrap .scroll-region-content');
        await scrollRegion.evaluate((element) => {
          const max = Math.max(0, element.scrollHeight - element.clientHeight);
          element.scrollTop = Math.min(120, max);
        });
        readerScrollTop = await scrollRegion.evaluate((element) => element.scrollTop);
        ensure(readerScrollTop > 0, 'Synthetic reader fixture must have a measurable scroll position.');
        readerAnchorTop = await mainWindow
          .locator('#message-list [data-message-id="loc-e01"]')
          .evaluate((element) => element.getBoundingClientRect().top);
        // Click the production toolbar button. Defer one macrotask so the Playwright bridge
        // returns before the app repopulates its reusable hot BrowserWindow as a Composer.
        await mainWindow.evaluate(() => {
          const button = document.querySelector('.muse-workbench-toolbar .mw-compose-button');
          if (!(button instanceof HTMLElement)) throw new Error('Native compose toolbar button missing.');
          window.setTimeout(() => button.click(), 0);
          return true;
        });
        composerPage = await waitFor(
          async () => {
            for (const page of app.windows()) {
              try {
                if ((await page.locator('.composer-inner-wrap').count()) > 0) return page;
              } catch {
                // A reusable hot window can be between its old and new renderer loads.
              }
            }
            return null;
          },
          Boolean,
          'native Composer component after toolbar click',
          15_000
        );
        await waitFor(
          () => composerPage.locator('.composer-inner-wrap').first().isVisible(),
          Boolean,
          'native Composer contents',
          15_000
        );
        ensure(Boolean(composerPage), 'Synthetic composer did not open in the portable build.');
        const composerBody = composerPage.locator('.composer-inner-wrap [contenteditable="true"]').first();
        await composerBody.waitFor({ state: 'visible', timeout: 15_000 });
        await composerBody.click();
        await composerPage.keyboard.type('MUSE-WAKE-SYNTHETIC-DRAFT-PRESERVE');
        ensure(
          (await composerBody.textContent()).includes('MUSE-WAKE-SYNTHETIC-DRAFT-PRESERVE'),
          'Synthetic draft text did not reach the Composer.'
        );
        const immediatelyPreserved = await mainWindow.evaluate(() => ({
          focused: window.$m.FocusedContentStore.focused('thread')?.id || null,
          selected: window.$m.MessageStore.items().map((item) => item.id),
          scrollTop:
            document.querySelector('#message-list .messages-wrap .scroll-region-content')?.scrollTop || 0,
        }));
        assert.deepEqual(
          immediatelyPreserved.selected,
          ['loc-e01'],
          'reader selection after opening Composer'
        );
        assert.ok(immediatelyPreserved.focused, 'focused reader row after opening Composer');
        assert.equal(
          immediatelyPreserved.scrollTop,
          readerScrollTop,
          'reader position after opening Composer'
        );
        await composerPage.screenshot({
          path: path.join(screenshotRoot, 'portable-rev-002-independent-composer.png'),
          scale: 'css',
        });
        const businessButton = mainWindow.locator(
          '.muse-workbench-toolbar button[aria-label="显示或隐藏 Muse 业务信息"]'
        );
        if ((await businessButton.getAttribute('aria-pressed')) !== 'true') {
          await businessButton.click();
        }
        await waitFor(
          () => businessButton.getAttribute('aria-pressed'),
          (value) => value === 'true',
          'Muse business sidebar toggle active'
        );
      }

      if (step.revision === 5) {
        const context = await mainWindow.evaluate(() =>
          window.__museWakeE2e.workbenchData.businessContextForMessage('loc-e01', 'synthetic-account-1')
        );
        assert.equal(context.matchStatus, 'exact');
        assert.equal(context.projects[0].title, 'Project A (updated)');
        console.log(
          `PORTABLE_PANEL_STATE ${JSON.stringify(
            await mainWindow.evaluate(() => ({
              selectedPanel: window.AppEnv.config.get('core.messageListSidebar.panel'),
              switcher: document.querySelector('.sidebar-panel-switcher')?.innerText || null,
              panelRoots: document.querySelectorAll('.sidebar-panels .muse-context-panel').length,
              sidebarColumns: document.querySelectorAll('.column-MessageListSidebar').length,
              panelRegistered: window.$m.ComponentRegistry
                .findComponentsMatching({ role: 'MessageListSidebar:Panel' })
                .map((component) => component.sidebarPanel?.id || null),
            }))
          )}`
        );
        const businessPanel = mainWindow.locator('.muse-context-panel');
        await waitFor(
          () => businessPanel.isVisible(),
          Boolean,
          'business side panel visible after revision 5',
          5_000
        );
        await businessPanel.getByRole('tab', { name: '项目' }).click();
        await waitFor(
          () => businessPanel.textContent(),
          (text) => text.includes('Project A (updated)'),
          'updated project in business side panel'
        );
        await mainWindow.screenshot({
          path: path.join(screenshotRoot, 'portable-rev-005-business-sidebar.png'),
          scale: 'css',
        });
      }

      const expectedVisibleRows = {
        2: ['loc-e01'],
        3: ['loc-e01'],
        4: ['loc-e01', 'loc-e02'],
        5: ['loc-e01', 'loc-e02'],
        6: ['loc-e01', 'loc-e02', 'loc-e03'],
        7: ['loc-e01', 'loc-e03'],
        8: ['loc-e01', 'loc-e02', 'loc-e03'],
        9: ['loc-e01', 'loc-e02'],
        10: ['loc-e01', 'loc-e02'],
        11: ['loc-e01', 'loc-e02'],
      }[step.revision];
      if (expectedVisibleRows) {
        const rowState = await waitFor(
          () => mainWindow.evaluate(() => window.__museWakeE2e.virtualRowState('dir_a')),
          (state) => JSON.stringify(state.visibleMessageIds) === JSON.stringify(expectedVisibleRows),
          `exact virtual list rows after revision ${step.revision}`,
          5_000
        );
        visibleRowsActual.push({ revision: step.revision, messageIds: rowState.visibleMessageIds });
        console.log(
          `PORTABLE_VIRTUAL_ROWS rev=${step.revision} ` + JSON.stringify(rowState)
        );
      }

      if (step.revision >= 2 && composerPage) {
        const preserved = await mainWindow.evaluate(() => ({
          focused: window.$m.FocusedContentStore.focused('thread')?.id || null,
          selected: window.$m.MessageStore.items().map((item) => item.id),
          scrollTop:
            document.querySelector('#message-list .messages-wrap .scroll-region-content')?.scrollTop || 0,
          anchorTop: document
            .querySelector('#message-list [data-message-id="loc-e01"]')
            ?.getBoundingClientRect().top,
        }));
        preserved.draft = await composerPage.evaluate(() =>
          Array.from(document.querySelectorAll('.composer-inner-wrap [contenteditable="true"]'))
            .map((element) => element.textContent || '')
            .join('')
        );
        if (step.revision < 12) {
          assert.deepEqual(
            preserved.selected,
            ['loc-e01'],
            `reader selection after revision ${step.revision}`
          );
          assert.ok(preserved.focused, `reader focus after revision ${step.revision}`);
          assert.ok(
            Number.isFinite(preserved.anchorTop) &&
              Math.abs(preserved.anchorTop - readerAnchorTop) <= 2,
            `reader content position after revision ${step.revision}: ${preserved.anchorTop} vs ${readerAnchorTop}`
          );
        } else {
          assert.ok(
            !preserved.selected.includes('loc-e01'),
            'directory tombstone clears the revoked virtual reader selection'
          );
        }
        assert.ok(preserved.draft.includes('MUSE-WAKE-SYNTHETIC-DRAFT-PRESERVE'));
        console.log(
          step.revision < 12
            ? `PORTABLE_READER_DRAFT_PRESERVED rev=${step.revision} ` +
                `scrollTop=${preserved.scrollTop} anchorTop=${preserved.anchorTop}`
            : `PORTABLE_DRAFT_PRESERVED_AFTER_DIRECTORY_REVOCATION rev=${step.revision}`
        );
      }

      if (step.revision === 7) {
        const keys = summary.mailKeys;
        assert.ok(!keys.includes('mk_E02'), 'privacy exclusion removes E02 from visible snapshot');
        await mainWindow.screenshot({
          path: path.join(screenshotRoot, 'portable-rev-007-privacy-exclusion.png'),
          scale: 'css',
        });
      }
      if (step.revision === 6) {
        const links = await mainWindow.evaluate(() =>
          window.__museWakeE2e.virtualStore.boundSnapshot().snapshot.mail_links
            .map((link) => ({ mail_key: link.mail_key, primary_dir_id: link.primary_dir_id }))
        );
        assert.equal(links.find((link) => link.mail_key === 'mk_E03')?.primary_dir_id, 'dir_a');
      }
      if (step.revision === 9) {
        assert.ok(!summary.exactMailKeys.includes('mk_E03'), 'revocation removes E03 exact mount');
      }
      if (step.revision === 12) {
        assert.ok(!summary.treeIds.includes('dir_a'), 'directory tombstone removes dir_a from tree');
        await mainWindow.screenshot({
          path: path.join(screenshotRoot, 'portable-rev-012-directory-revoked.png'),
          scale: 'css',
        });
      }

      if (step.revision < 12 && branchRevision === step.revision) {
        branchRevision = step.revision + 1;
      }
      if (step.revision === 6) releaseRevision7AfterRace = true;
    }

    await waitFor(
      () => requests.filter((entry) => entry.status === 304).length,
      (count) => count > 0,
      'conditional 304 after rev-012',
      15_000
    );
    const statusHistory = await mainWindow.evaluate(() => window.__museWakeStatusHistory || []);
    assert.ok(
      requests.some((entry) => entry.status === 503 && entry.revision === 8),
      'one-shot synthetic outage reached the snapshot client'
    );
    assert.ok(
      statusHistory.some((item) => item.kind === 'offline-cache'),
      'the cached snapshot remained available during the one-shot outage'
    );
    assert.ok(statusHistory.some((item) => item.kind === 'normal' && item.revision === 8), 'rev-008 recovered');

    const pairing = JSON.parse(
      fs.readFileSync(path.join(prepRoot, 'data', 'pairing', 'remote_links.json'), 'utf8')
    );
    const dateConservative = await mainWindow.evaluate((links) => {
      const resource = window.AppEnv.getLoadSettings().resourcePath;
      const path = require('path');
      const match = require(
        path.join(resource, 'internal_packages/account-sidebar/lib/muse-protocol-v1.js')
      ).matchProtocolV1MailLinks;
      const local = window.__museWakeE2e.messages
        .filter((message) => message.accountId === 'synthetic-account-1')
        .map((message) => ({
          id: message.id,
          accountId: message.accountId,
          headerMessageId: message.headerMessageId,
          from: message.from.map((contact) => ({ email: contact.email })),
          subject: message.subject,
          date: message.date,
          dateEstimated: true,
          draft: false,
        }));
      const currentSnapshot = window.__museWakeE2e.virtualStore.boundSnapshot().snapshot;
      const result = match(
        { ...currentSnapshot, mail_links: links },
        local,
        'synthetic-e2e',
        'synthetic-account-1'
      );
      return result.map((item) => ({ mail_key: item.mail_key, status: item.status, mount: item.status === 'exact' }));
    }, pairing.mail_links);
    const candidateStatus = dateConservative.find((item) => item.mail_key === 'mk_cand')?.status;
    assert.equal(candidateStatus, 'unmatched', 'uncertain local date downgrades candidate to unmatched');
    assert.ok(dateConservative.every((item) => item.mount === (item.status === 'exact')));

    const contentRequests = requests.filter((entry) => entry.route.includes('/contents/'));
    const pinnedRefsValid = contentRequests
      .filter((entry) => entry.status === 200)
      .every((entry) => entry.ref === branchSha.get(entry.revision));
    assert.ok(pinnedRefsValid, 'all content requests use a fixed commit SHA');
    const branchConditionalRequests = requests.filter(
      (entry) => entry.route.endsWith('/commits/snapshot') && entry.ifNoneMatch
    ).length;
    const report = {
      build: { executablePath, version: '2.0.3', syntheticProfile: profileDir },
      sequence: sequenceActual,
      visibleRows: visibleRowsActual,
      automaticPolling: true,
      expectedRevisions: descriptor.revision_range,
      acceptedRevisions: sequenceActual.map((entry) => entry.revision),
      mockApi: {
        apiBaseUrl,
        requestCount: requests.length,
        branchConditionalRequests,
        notModifiedResponses: requests.filter((entry) => entry.status === 304).length,
        simulatedRev8OutageResponses: requests.filter((entry) => entry.status === 503).length,
        raceAtRevision6AdvancedTo7BeforeContents: raceAdvancedAtRevision6,
        allContentsPinnedToSha: pinnedRefsValid,
        requests,
      },
      candidateWithUntrustedLocalDate: candidateStatus,
      statusHistory,
      screenshots: fs.readdirSync(screenshotRoot),
    };
    fs.writeFileSync(path.join(outputRoot, 'portable-e2e-report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(
      path.join(outputRoot, 'portable-e2e-request-trace.jsonl'),
      requests.map((entry) => JSON.stringify(entry)).join('\n') + '\n'
    );
    console.log(JSON.stringify({
      acceptedRevisions: report.acceptedRevisions,
      requestCount: report.mockApi.requestCount,
      branchConditionalRequests,
      notModifiedResponses: report.mockApi.notModifiedResponses,
      simulatedRev8OutageResponses: report.mockApi.simulatedRev8OutageResponses,
      candidateWithUntrustedLocalDate: candidateStatus,
      screenshots: report.screenshots,
    }, null, 2));

    await mainWindow.evaluate(() => window.__museWakeE2e.syncStore.stop());
    if (composerPage) await composerPage.close().catch(() => undefined);
    await app.close();
  } catch (error) {
    console.error('PORTABLE_E2E_FAILURE', error.stack || error);
    if (mainWindow && !mainWindow.isClosed()) {
      try {
        console.error('PORTABLE_E2E_UI_DIAG', JSON.stringify(await mainWindow.evaluate(() => ({
          url: location.href,
          bodyClass: document.body.className,
          toolbarCount: document.querySelectorAll('.muse-workbench-toolbar').length,
          toolbarText: document.querySelector('.muse-workbench-toolbar')?.innerText || null,
          rootSheet: window.$m?.WorkspaceStore?.rootSheet?.()?.name || null,
          layout: window.$m?.WorkspaceStore?.layoutMode?.() || null,
          focused: window.$m?.FocusedContentStore?.focused?.('thread')?.id || null,
          selectedMessageIds: window.$m?.MessageStore?.items?.().map((item) => item.id) || [],
        }))));
        await mainWindow.screenshot({
          path: path.join(screenshotRoot, 'portable-failure-ui-state.png'),
          scale: 'css',
        });
      } catch (diagnosticError) {
        console.error('PORTABLE_E2E_UI_DIAG_FAILED', diagnosticError.message || diagnosticError);
      }
    }
    if (app) {
      if (mainWindow && !mainWindow.isClosed()) {
        await mainWindow.evaluate(() => window.__museWakeE2e?.syncStore?.stop()).catch(() => undefined);
      }
      const closed = await Promise.race([
        app.close().then(() => true).catch(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 3_000)),
      ]);
      if (!closed) app.process().kill('SIGKILL');
    }
    throw error;
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
