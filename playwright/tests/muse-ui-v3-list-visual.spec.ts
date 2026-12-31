import { test, expect, ElectronApplication, Page } from '@playwright/test';
import { _electron as electron } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { APP_ROOT } from '../helpers';

const accountId = 'muse-ui-v3-isolated-account';
const selfAddress = 'fixture-user@muse-workbench.test';
const appPath = path.resolve(__dirname, '../../app');
const storePath = path.join(appPath, 'internal_packages/thread-list/lib/thread-list-store.ts');
const dataSourcePath = path.join(
  appPath,
  'internal_packages/thread-list/lib/thread-list-data-source.ts'
);
const uiUtilsPath = path.join(appPath, 'src/thread-list-ui-utils.ts');
const virtualStorePath = path.join(
  appPath,
  'internal_packages/account-sidebar/lib/muse-virtual-directory-store.ts'
);
const visualDir = path.resolve(
  __dirname,
  '../../artifacts/MuseWorkbench-ui-v3-list-win32-x64/visual-acceptance'
);

let electronApp: ElectronApplication;
let mainWindow: Page;
let configDir = '';

test.beforeAll(async () => {
  fs.mkdirSync(visualDir, { recursive: true });
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-workbench-ui-v3-isolated-'));
  const account = {
    id: accountId,
    metadata: [],
    name: 'Isolated UI Fixture',
    provider: 'imap',
    emailAddress: selfAddress,
    settings: {
      imap_host: '127.0.0.1',
      imap_port: 1,
      imap_username: 'fixture-only',
      imap_security: 'none',
      imap_allow_insecure_ssl: false,
      smtp_host: '127.0.0.1',
      smtp_port: 1,
      smtp_username: 'fixture-only',
      smtp_security: 'none',
      smtp_allow_insecure_ssl: false,
      container_folder: '',
    },
    label: '隔离测试邮箱',
    autoaddress: { type: 'bcc', value: '' },
    aliases: ['sales@muse-workbench.test'],
    syncState: 'ok',
    authedAt: 0,
    color: '',
    __cls: 'Account',
  };
  fs.writeFileSync(
    path.join(configDir, 'config.json'),
    JSON.stringify(
      {
        '*': {
          env: 'production',
          core: {
            themes: ['ui-light'],
            workspace: { mode: 'split', interfaceZoom: 1 },
            keymapTemplate: 'Gmail',
            whatsNew: { seen: '2.0' },
            tutorial: { seen: ['ActivityListButton'] },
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

  electronApp = await electron.launch({
    args: [APP_ROOT, '--enable-logging', '--dev', '--config-dir-path', configDir],
    env: { ...process.env, PLAYWRIGHT: '1', MUSE_WORKBENCH: '1' },
    timeout: 30_000,
  });
  const recordErrors = (page: Page) => {
    page.on('pageerror', (error) => console.error('[ui-v3 renderer]', error.stack || error));
  };
  electronApp.on('window', recordErrors);
  electronApp.windows().forEach(recordErrors);

  const started = Date.now();
  while (!mainWindow && Date.now() - started < 20_000) {
    for (const page of electronApp.windows()) {
      try {
        const raw = new URL(page.url()).searchParams.get('loadSettings');
        const settings = raw ? JSON.parse(decodeURIComponent(raw)) : {};
        if (
          settings.windowType === 'default' &&
          (await page.locator('.muse-workbench-toolbar').count())
        ) {
          mainWindow = page;
          break;
        }
      } catch {
        // Wait for the isolated main window and production packages to mount.
      }
    }
    if (!mainWindow) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!mainWindow) throw new Error('Isolated UI v3 main window did not load.');

  await mainWindow.evaluate(
    ({
      testAccountId,
      testSelfAddress,
      sourcePath,
      dataSourcePath: rowSourcePath,
      uiUtilsPath: presentationUtilsPath,
      directoryStorePath,
    }) => {
      const m = (window as any).$m;
      const {
        AccountStore,
        CategoryStore,
        Contact,
        File,
        Folder,
        MailboxPerspective,
        Message,
        Thread,
      } = m;
      const inbox = new Folder({
        id: 'fixture-v3-inbox',
        accountId: testAccountId,
        role: 'inbox',
        path: 'INBOX',
        localStatus: {},
      });
      const sent = new Folder({
        id: 'fixture-v3-sent',
        accountId: testAccountId,
        role: 'sent',
        path: 'Sent',
        localStatus: {},
      });
      const archive = new Folder({
        id: 'fixture-v3-archive',
        accountId: testAccountId,
        role: 'user',
        path: '客户归档',
        localStatus: {},
      });
      const categories = [inbox, sent, archive];
      CategoryStore._categoryCache[testAccountId] = Object.fromEntries(
        categories.map((item: any) => [item.id, item])
      );
      CategoryStore._standardCategories[testAccountId] = [inbox, sent];
      CategoryStore._userCategories[testAccountId] = [archive];

      const messages: any[] = [];
      const threadsById = new Map<string, any>();
      const receivedContact = (n: number) =>
        new Contact({
          accountId: testAccountId,
          name: n < 6 ? 'Moti Fixture' : `客户联系人 ${String(n).padStart(3, '0')}`,
          email: n < 6 ? 'moti@customer.example.test' : `customer${n}@customer.example.test`,
        });
      const own = new Contact({ accountId: testAccountId, name: '我', email: testSelfAddress });
      const now = new Date();
      const localDate = (daysAgo: number, hour: number) => {
        const date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 10);
        date.setDate(date.getDate() - daysAgo);
        return date;
      };
      const dayBuckets = [0, 1, 3, 12];

      for (let index = 0; index < 126; index++) {
        const outgoing = index % 4 === 1 || index === 5;
        const sameConversation = index < 6;
        const threadId = sameConversation ? 'fixture-v3-thread-moti' : `fixture-v3-thread-${index}`;
        const sender = receivedContact(index);
        const recipients =
          index % 11 === 0
            ? [
                sender,
                new Contact({
                  accountId: testAccountId,
                  name: '同事',
                  email: 'team@muse-workbench.test',
                }),
              ]
            : [sender];
        const date = localDate(dayBuckets[Math.floor(index / 32)] || 12, 15 - (index % 10));
        const subject = sameConversation
          ? 'RE: New touch display'
          : index % 7 === 0
            ? `长主题中文验收 ${index} · 7.5 inch display module samples and touch panel review with a deliberately long English continuation`
            : index % 9 === 0
              ? `系统通知：测试收件规则与目录同步 ${index}`
              : `合成邮件 ${index} · ${index % 2 ? '项目参数确认' : '报价资料更新'}`;
        const message = new Message({
          id: `fixture-v3-message-${index}`,
          headerMessageId: `<fixture-v3-${index}@muse-workbench.test>`,
          threadId,
          accountId: testAccountId,
          from: outgoing ? [own] : [sender],
          to: outgoing ? recipients : [own],
          cc:
            index % 11 === 0
              ? [
                  new Contact({
                    accountId: testAccountId,
                    name: '抄送同事',
                    email: 'colleague@muse-workbench.test',
                  }),
                ]
              : [],
          bcc: [],
          replyTo: [],
          subject,
          snippet: `合成邮件预览 ${index}，仅用于隔离 UI 验收，不包含真实业务信息。`,
          body: `<p>Fixture body ${index}. No real customer or mailbox data.</p>`,
          date,
          files:
            index % 5 === 0
              ? [
                  new File({
                    id: `fixture-v3-file-${index}`,
                    messageId: `fixture-v3-message-${index}`,
                    filename: `fixture-${index}.pdf`,
                    size: 2048,
                    contentType: 'application/pdf',
                  }),
                ]
              : [],
          draft: false,
          unread: index % 6 === 0,
          starred: false,
          folders: outgoing
            ? { [sent.id]: 0 }
            : index % 3 === 0
              ? { [archive.id]: index % 6 === 0 ? 1 : 0, [inbox.id]: index % 6 === 0 ? 1 : 0 }
              : { [inbox.id]: index % 6 === 0 ? 1 : 0 },
        });
        messages.push(message);
        const thread =
          threadsById.get(threadId) ||
          new Thread({
            id: threadId,
            accountId: testAccountId,
            subject,
            snippet: message.snippet,
            unread: false,
            starred: false,
            attachmentCount: 0,
            firstMessageTimestamp: date,
            lastMessageReceivedTimestamp: date,
            lastMessageSentTimestamp: date,
            participants: [sender, own],
            categories: [inbox],
            inAllMail: true,
          });
        thread.subject = subject;
        thread.snippet = message.snippet;
        thread.unread = thread.unread || message.unread;
        thread.attachmentCount += message.files.length ? 1 : 0;
        thread.firstMessageTimestamp =
          date < thread.firstMessageTimestamp ? date : thread.firstMessageTimestamp;
        if (outgoing) thread.lastMessageSentTimestamp = date;
        else thread.lastMessageReceivedTimestamp = date;
        thread.participants = [sender, own];
        thread.categories = [index % 3 === 0 ? archive : inbox];
        thread.__messages = [...(thread.__messages || []), message];
        threadsById.set(threadId, thread);
      }

      const nativeRows = [...threadsById.values()]
        .map((thread: any) => {
          const row: any = new Thread(thread);
          row.__messages = thread.__messages;
          return row;
        })
        .sort(
          (a: any, b: any) =>
            new Date(b.lastMessageReceivedTimestamp || b.lastMessageSentTimestamp).getTime() -
            new Date(a.lastMessageReceivedTimestamp || a.lastMessageSentTimestamp).getTime()
        );
      const createVirtualRow = require(rowSourcePath).createVirtualMessageRow;
      const linkedIds = messages
        .filter(
          (message: any) =>
            message.id !== 'fixture-v3-message-24' && message.id !== 'fixture-v3-message-25'
        )
        .map((message: any) => message.id);
      const makeVirtualRows = (ids: string[], folderId: string) =>
        ids
          .map((id) => messages.find((message) => message.id === id))
          .filter(Boolean)
          .map((message: any) =>
            createVirtualRow(threadsById.get(message.threadId), message, folderId)
          );
      const allIncomingRows = makeVirtualRows(
        messages
          .filter(
            (message) => !message.from.some((contact: any) => contact.email === testSelfAddress)
          )
          .map((message) => message.id),
        'muse-all-incoming'
      );
      const microIds = messages
        .filter((message, index) => index >= 6 && index < 16)
        .map((message) => message.id);
      const motiIds = messages
        .filter((message, index) => index < 6 && [0, 1, 3, 5].includes(index))
        .map((message) => message.id);
      const projectRows = makeVirtualRows(microIds, 'fixture-v3-micro-parent');
      const motiRows = makeVirtualRows(motiIds, 'fixture-v3-moti-project');
      const exactRows = makeVirtualRows(linkedIds, 'fixture-v3-all-exact');
      const mailKeyFor = (messageId: string) =>
        `fixture-v3-mail-key-${messages.findIndex((message) => message.id === messageId)}`;
      const presentation = require(presentationUtilsPath);
      const groupRows = (rows: any[]) =>
        presentation.attachDateGroupMetadata(
          rows,
          require(rowSourcePath).timestampForThreadListItem
        );
      const rowSets = {
        nativeRows: groupRows(nativeRows),
        allIncomingRows: groupRows(allIncomingRows),
        projectRows: groupRows(projectRows),
        motiRows: groupRows(motiRows),
        exactRows: groupRows(exactRows),
        messages,
        threadsById,
        categories,
      };

      const virtualStore = require(directoryStorePath).default;
      const mailLinks = messages.map((message: any, index: number) => ({
        mail_key: `fixture-v3-mail-key-${index}`,
        project_ids:
          index < 6
            ? ['fixture-v3-project-moti']
            : index >= 6 && index < 16
              ? [index % 2 ? 'fixture-v3-project-shanu' : 'fixture-v3-project-brendan']
              : [],
        direction: message.from.some((contact: any) => contact.email === testSelfAddress)
          ? 'out'
          : 'in',
        summary: `Muse 合成摘要 ${index}`,
      }));
      virtualStore._data = {
        virtualRoots: [
          {
            id: 'fixture-v3-inbox-root',
            name: 'Inbox 项目',
            accountId: testAccountId,
            realFolderId: inbox.id,
            realFolderRole: 'inbox',
            realFolderPath: 'INBOX',
            kind: 'system',
            museMailIds: [],
            children: [
              {
                id: 'fixture-v3-micro-parent',
                name: 'Micro Consulting',
                kind: 'customer',
                museMailIds: microIds.map(mailKeyFor),
                children: [
                  {
                    id: 'fixture-v3-brendan',
                    name: 'Brendan 合成项目',
                    kind: 'project',
                    museMailIds: microIds.filter((_, i) => i % 2 === 0).map(mailKeyFor),
                  },
                  {
                    id: 'fixture-v3-shanu',
                    name: 'Shanu 合成项目',
                    kind: 'project',
                    museMailIds: microIds.filter((_, i) => i % 2 === 1).map(mailKeyFor),
                  },
                ],
              },
            ],
          },
          {
            id: 'fixture-v3-moti-root',
            name: 'Moti Projects',
            accountId: testAccountId,
            realFolderId: archive.id,
            realFolderPath: '客户归档',
            kind: 'customer',
            museMailIds: [],
            children: [
              {
                id: 'fixture-v3-moti-project',
                name: 'Moti 7.5 inch 样品',
                kind: 'project',
                museMailIds: motiIds.map(mailKeyFor),
              },
            ],
          },
        ],
        mailMappings: messages
          .filter((message: any, index: number) => index !== 24 && index !== 25)
          .map((message: any, index: number) => ({
            museMailId: mailKeyFor(message.id),
            localMessageId: message.id,
          })),
      };
      virtualStore._legacyData = virtualStore._data;
      virtualStore._binding = { mailbox_key: 'fixture-v3', account_id: testAccountId };
      virtualStore._snapshot = {
        manifest: {
          mailbox_key: 'fixture-v3',
          revision: 999,
          updated_at: new Date().toISOString(),
        },
        customers: [
          { customer_id: 'fixture-v3-customer', name: 'Micro Consulting' },
          { customer_id: 'fixture-v3-moti-customer', name: 'Moti Fixture' },
        ],
        projects: [
          {
            project_id: 'fixture-v3-project-brendan',
            customer_id: 'fixture-v3-customer',
            title: 'Brendan 合成项目',
            status: '等待确认',
          },
          {
            project_id: 'fixture-v3-project-shanu',
            customer_id: 'fixture-v3-customer',
            title: 'Shanu 合成项目',
            status: '处理中',
          },
          {
            project_id: 'fixture-v3-project-moti',
            customer_id: 'fixture-v3-moti-customer',
            title: 'Moti 7.5 inch 样品',
            status: '样品准备',
          },
        ],
        mail_links: mailLinks,
        directories: [],
        dir_aliases: [],
        tombstones: [],
        mail_aliases: [],
        snapshotDigest: 'synthetic-ui-v3-only',
      };
      virtualStore._matches = messages
        .filter((message: any, index: number) => index !== 24 && index !== 25)
        .map((message: any, index: number) => ({
          mail_key: `fixture-v3-mail-key-${messages.indexOf(message)}`,
          local_message_id: message.id,
          status: 'exact',
        }));
      virtualStore._runRematch = () => Promise.resolve();
      virtualStore.trigger();

      const account = AccountStore.accountForId(testAccountId);
      account.syncState = 'ok';
      account.syncError = null;
      AccountStore.trigger();
      const online = m.OnlineStatusStore;
      online._offlineProcesses = {};
      online.trigger();
      const progress = m.FolderSyncProgressStore;
      progress._statesByAccount[testAccountId] = {
        INBOX: { busy: false, scanProgress: 1, bodyProgress: 1 },
      };
      progress.trigger();

      const store = require(sourcePath).default;
      const kit = require('mailspring-component-kit');
      const installRows = (rows: any[]) => {
        store._dataSourceUnlisten?.();
        store._dataSource?.cleanup();
        const dataSource = new kit.ListTabular.DataSource.DumbArrayDataSource();
        dataSource.setItems(rows);
        store._dataSource = dataSource;
        store._dataSourceUnlisten = dataSource.listen(store._onDataChanged, store);
        store.trigger(store);
      };
      store._createFilteredDataSource = async (perspective: any, filter: string) => {
        let rows =
          perspective?.virtualFolderId === 'muse-all-incoming'
            ? rowSets.allIncomingRows
            : perspective?.virtualFolderId === 'fixture-v3-moti-project'
              ? rowSets.motiRows
              : perspective?.virtualFolderId === 'fixture-v3-micro-parent'
                ? rowSets.projectRows
                : rowSets.nativeRows;
        if (filter === 'unread')
          rows = rows.filter(
            (row: any) => row.unread || row.__messages?.some((message: any) => message.unread)
          );
        if (filter === 'attachments')
          rows = rows.filter(
            (row: any) =>
              row.attachmentCount > 0 ||
              row.__messages?.some((message: any) => message.files.length > 0)
          );
        const dataSource = new kit.ListTabular.DataSource.DumbArrayDataSource();
        dataSource.setItems(rows);
        return dataSource;
      };

      const inboxPerspective = MailboxPerspective.forInbox([testAccountId]);
      m.FocusedPerspectiveStore._current = inboxPerspective;
      m.FocusedPerspectiveStore.trigger();
      store._listFilter = 'all';
      installRows(rowSets.nativeRows);

      const messageStore = m.MessageStore;
      messageStore._fetchFromCache = function (id: string) {
        const focused = m.FocusedContentStore.focused('thread');
        const row =
          rowSets.nativeRows
            .concat(rowSets.allIncomingRows, rowSets.projectRows, rowSets.motiRows)
            .find((candidate: any) => candidate.id === id || candidate.id === focused?.id) ||
          rowSets.nativeRows[0];
        this._thread = row;
        this._items = row.__messages || [];
        this._itemsLoading = false;
        this._showingHiddenItems = false;
        this._itemsExpanded = Object.fromEntries(
          this._items.map((item: any) => [item.id, 'default'])
        );
        this.trigger();
        return Promise.resolve();
      };
      messageStore._markAsRead = () => undefined;
      (window as any).__museUiV3 = {
        rowSets,
        installRows,
        inboxPerspective,
        exactRows,
        virtualStore,
      };
    },
    {
      testAccountId: accountId,
      testSelfAddress: selfAddress,
      sourcePath: storePath,
      dataSourcePath,
      uiUtilsPath,
      directoryStorePath: virtualStorePath,
    }
  );

  await expect(mainWindow.locator('.thread-list .list-item').first()).toBeVisible({
    timeout: 15_000,
  });
});

test.afterAll(async () => {
  if (electronApp) {
    for (const page of electronApp.windows())
      await page.close({ runBeforeUnload: false }).catch(() => undefined);
    await electronApp.close();
  }
  if (configDir && fs.existsSync(configDir)) fs.rmSync(configDir, { recursive: true, force: true });
});

async function resizeTo(width: number, height: number) {
  await mainWindow.setViewportSize({ width, height });
  await mainWindow.evaluate(() => window.dispatchEvent(new Event('resize')));
  await mainWindow.waitForTimeout(250);
  await mainWindow.setViewportSize({ width, height });
  await expect
    .poll(async () => Math.abs((await mainWindow.evaluate(() => innerWidth)) - width))
    .toBeLessThanOrEqual(1);
  await mainWindow.waitForTimeout(200);
}

async function setSyntheticSyncState(state: 'ok' | 'sync_error', error: any = null) {
  await mainWindow.evaluate(
    ({ accountId: testAccountId, syncState, syncError }) => {
      const m = (window as any).$m;
      const account = m.AccountStore.accountForId(testAccountId);
      account.syncState = syncState;
      account.syncError = syncError;
      m.AccountStore.trigger();
      m.OnlineStatusStore._offlineProcesses = {};
      m.OnlineStatusStore.trigger();
      m.FolderSyncProgressStore._statesByAccount[testAccountId] = {
        INBOX: { busy: false, scanProgress: 1, bodyProgress: 1 },
      };
      m.FolderSyncProgressStore.trigger();
    },
    { accountId, syncState: state, syncError: error }
  );
}

async function installRows(
  key: 'nativeRows' | 'allIncomingRows' | 'projectRows' | 'motiRows' | 'exactRows'
) {
  await mainWindow.evaluate((rowSetKey) => {
    const fixture = (window as any).__museUiV3;
    fixture.installRows(fixture.rowSets[rowSetKey]);
  }, key);
  await expect(mainWindow.locator('.thread-list .list-item').first()).toBeVisible();
}

test('production list UI v3 renders 126 synthetic messages, controls, directions and fixed-row scroll safely', async () => {
  await resizeTo(1536, 816);
  const wideLayout = await mainWindow.evaluate(() => ({
    listWidth: document.querySelector('.column-ThreadList')?.getBoundingClientRect().width || 0,
  }));
  expect(wideLayout.listWidth).toBeCloseTo(320, 0);
  await setSyntheticSyncState('ok');
  await expect(
    mainWindow.locator('.notifications .notification').filter({ hasText: 'Muse Workbench' })
  ).toBeVisible();
  const defaultClientNotification = mainWindow
    .locator('.notifications .notification')
    .filter({ hasText: 'Muse Workbench' });
  await defaultClientNotification.locator('.action').filter({ hasText: '不' }).click();
  await expect(defaultClientNotification).toBeHidden();
  const fixtureCounts = await mainWindow.evaluate(() => {
    const rows = (window as any).__museUiV3.rowSets;
    return {
      messages: rows.messages.length,
      nativeThreads: rows.nativeRows.length,
      allIncoming: rows.allIncomingRows.length,
      micro: rows.projectRows.length,
      moti: rows.motiRows.length,
    };
  });
  expect(fixtureCounts.messages).toBe(126);
  expect(fixtureCounts.allIncoming).toBeGreaterThan(80);
  expect(fixtureCounts.micro).toBe(10);
  expect(fixtureCounts.moti).toBe(4);

  await installRows('nativeRows');
  await mainWindow.locator('.thread-list .list-item').first().click();
  const focusedThreadId = () =>
    mainWindow.evaluate(() => (window as any).$m.FocusedContentStore.focused('thread')?.id || null);
  const firstFocusedThreadId = await focusedThreadId();
  expect(firstFocusedThreadId).toBeTruthy();
  await mainWindow.keyboard.press('ArrowDown');
  await expect.poll(focusedThreadId).not.toBe(firstFocusedThreadId);
  await mainWindow.keyboard.press('ArrowUp');
  await expect.poll(focusedThreadId).toBe(firstFocusedThreadId);
  await mainWindow.waitForTimeout(250);
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '01-inbox-1536x816.png'),
    scale: 'css',
  });

  await mainWindow.getByRole('tab', { name: '全部来信' }).click();
  await expect(mainWindow.getByRole('tab', { name: '全部来信' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await installRows('allIncomingRows');
  await mainWindow.locator('.thread-list .list-item').first().click();
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '02-all-incoming-1536x816.png'),
    scale: 'css',
  });

  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const fixture = (window as any).__museUiV3;
    m.FocusedPerspectiveStore._current = m.MailboxPerspective.forMuseVirtualDirectory(
      'muse-ui-v3-isolated-account',
      'fixture-v3-inbox',
      'fixture-v3-micro-parent',
      'Micro Consulting',
      fixture.rowSets.projectRows.map((row: any) => row.virtualMessageId)
    );
    fixture.installRows(fixture.rowSets.projectRows);
  });
  await mainWindow.waitForTimeout(150);
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '03-micro-consulting-projects-1536x816.png'),
    scale: 'css',
  });

  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const fixture = (window as any).__museUiV3;
    m.FocusedPerspectiveStore._current = m.MailboxPerspective.forMuseVirtualDirectory(
      'muse-ui-v3-isolated-account',
      'fixture-v3-archive',
      'fixture-v3-moti-project',
      'Moti 7.5 inch 样品',
      fixture.rowSets.motiRows.map((row: any) => row.virtualMessageId)
    );
    fixture.installRows(fixture.rowSets.motiRows);
  });
  await mainWindow.waitForTimeout(150);
  const motiRows = await mainWindow
    .locator('.thread-list .list-item')
    .evaluateAll((items) => items.map((item) => item.textContent || ''));
  expect(motiRows.length).toBe(4);
  expect(motiRows.every((text) => text.includes('RE: New touch display'))).toBe(true);
  expect(motiRows.some((text) => text.includes('我 →'))).toBe(true);
  expect(motiRows.some((text) => text.includes('Moti Fixture'))).toBe(true);
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '04-moti-same-subject-directions-1536x816.png'),
    scale: 'css',
  });

  const unreadFilter = mainWindow.getByRole('button', { name: '未读' });
  await unreadFilter.click();
  await expect(unreadFilter).toHaveAttribute('aria-pressed', 'true');
  const unreadVisible = await mainWindow.locator('.thread-list .list-item').count();
  expect(unreadVisible).toBeGreaterThan(0);
  await mainWindow.getByRole('button', { name: '有附件' }).click();
  await expect(mainWindow.getByRole('button', { name: '有附件' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  const attachmentVisible = await mainWindow.locator('.thread-list .list-item').count();
  expect(attachmentVisible).toBeGreaterThan(0);
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '05-unread-attachment-filters-1536x816.png'),
    scale: 'css',
  });
  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const fixture = (window as any).__museUiV3;
    m.FocusedPerspectiveStore._current = fixture.inboxPerspective;
    m.FocusedPerspectiveStore.trigger();
  });
  await expect(mainWindow.getByRole('button', { name: '全部', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await installRows('nativeRows');

  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const fixture = (window as any).__museUiV3;
    m.FocusedPerspectiveStore._current = fixture.inboxPerspective;
    m.FocusedPerspectiveStore.trigger();
    fixture.installRows(fixture.rowSets.nativeRows);
  });
  await mainWindow.waitForTimeout(200);
  await mainWindow.evaluate(() => {
    const list = document.querySelector('.thread-list .scroll-region-content') as HTMLElement;
    list.scrollTop = 3800;
    list.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await mainWindow.waitForTimeout(250);
  const scrollMeasure = await mainWindow.evaluate(() => {
    const list = document.querySelector('.thread-list .scroll-region-content') as HTMLElement;
    return {
      dataSourceCount:
        (window as any).$m.ThreadListStore?.dataSource?.()?.count?.() ||
        (window as any).__museUiV3.rowSets.exactRows.length,
      renderedRows: document.querySelectorAll('.thread-list .list-item').length,
      scrollTop: list.scrollTop,
      scrollHeight: list.scrollHeight,
      clientHeight: list.clientHeight,
    };
  });
  expect(scrollMeasure.dataSourceCount).toBeGreaterThan(100);
  expect(scrollMeasure.renderedRows).toBeGreaterThan(0);
  expect(scrollMeasure.scrollTop).toBeGreaterThan(0);
  await setSyntheticSyncState('ok');
  await mainWindow.evaluate(() => {
    const list = document.querySelector('.thread-list .scroll-region-content') as HTMLElement;
    list.scrollTop = 0;
    list.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await mainWindow.waitForTimeout(150);
  await mainWindow.screenshot({
    path: path.join(visualDir, '06-time-groups-long-scroll-1536x816.png'),
    scale: 'css',
  });
  await mainWindow.evaluate(() => {
    const list = document.querySelector('.thread-list .scroll-region-content') as HTMLElement;
    list.scrollTop = 3800;
    list.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await mainWindow.waitForTimeout(150);
  await mainWindow.screenshot({
    path: path.join(visualDir, '06b-long-list-scrolled-1536x816.png'),
    scale: 'css',
  });

  await mainWindow.evaluate(() => {
    const firstRow = document.querySelector('.thread-list .list-item') as HTMLElement;
    firstRow?.click();
    const list = document.querySelector('.thread-list') as HTMLElement;
    list.scrollTop = 0;
  });
  await resizeTo(1280, 800);
  const sideToggle = mainWindow.getByRole('button', { name: '显示或隐藏 Muse 业务信息' });
  if ((await sideToggle.getAttribute('aria-pressed')) === 'true') await sideToggle.click();
  await setSyntheticSyncState('ok');
  const closedSidebarLayout = await mainWindow.evaluate(() => ({
    viewportWidth: innerWidth,
    listWidth: document.querySelector('.column-ThreadList')?.getBoundingClientRect().width || 0,
    listStyle: document.querySelector('.column-ThreadList')?.getAttribute('style') || '',
    savedWidth: (window as any).AppEnv?.getColumnWidth?.('ThreadList') ?? null,
    readerWidth: document.querySelector('.column-MessageList')?.getBoundingClientRect().width || 0,
  }));
  expect(closedSidebarLayout.listWidth).toBeCloseTo(300, 0);
  await mainWindow.screenshot({
    path: path.join(visualDir, '07-list-reading-1280x800.png'),
    scale: 'css',
  });
  await sideToggle.click();
  await expect(mainWindow.locator('.column-MessageListSidebar')).toBeVisible();
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '08-business-sidebar-overlay-1280x800.png'),
    scale: 'css',
  });

  for (const folderName of ['Inbox', 'Inbox 项目']) {
    const folderLabel = mainWindow.getByText(folderName, { exact: true });
    if (await folderLabel.count()) {
      const treeItem = folderLabel.locator('xpath=ancestor::*[@role="treeitem"][1]');
      const arrow = treeItem.locator('.disclosure-triangle');
      if ((await arrow.count()) && !((await treeItem.getAttribute('aria-expanded')) === 'true')) {
        await arrow.click();
      }
    }
  }
  await mainWindow.waitForTimeout(150);
  const iconMeasure = await mainWindow.evaluate(() => {
    const real = Array.from(document.querySelectorAll('.account-sidebar .outline-view .item')).find(
      (item) => item.textContent?.toLowerCase().includes('inbox')
    ) as HTMLElement;
    const virtual = Array.from(
      document.querySelectorAll('.account-sidebar .outline-view .item.muse-virtual-folder')
    ).find((item) => item.textContent?.includes('Micro Consulting')) as HTMLElement;
    const realIcon = real?.querySelector('.icon img') as HTMLElement | null;
    const virtualIcon = virtual?.querySelector('.icon img') as HTMLElement | null;
    return {
      realIcon: realIcon
        ? {
            width: getComputedStyle(realIcon).width,
            height: getComputedStyle(realIcon).height,
            zoom: getComputedStyle(realIcon).zoom,
          }
        : null,
      virtualIcon: virtualIcon
        ? {
            width: getComputedStyle(virtualIcon).width,
            height: getComputedStyle(virtualIcon).height,
          }
        : null,
      virtualMarker: virtualIcon
        ? getComputedStyle(virtualIcon.parentElement!, '::after').backgroundColor
        : null,
      rowHeight: virtual ? getComputedStyle(virtual).height : null,
    };
  });
  fs.writeFileSync(
    path.join(visualDir, 'computed-folder-icons.json'),
    JSON.stringify(iconMeasure, null, 2)
  );
  expect(Number.parseFloat(iconMeasure.realIcon?.width || '0')).toBeCloseTo(16, 1);
  expect(iconMeasure.virtualMarker).toBe('rgb(36, 87, 197)');
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '09-real-virtual-folder-icons-1280x800.png'),
    scale: 'css',
  });

  await mainWindow.evaluate(() => {
    const store = (window as any).__museUiV3.virtualStore;
    store._snapshot = null;
    store._matches = [];
    store.trigger();
  });
  await installRows('nativeRows');
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '10-native-list-without-muse-data-1280x800.png'),
    scale: 'css',
  });
  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const account = m.AccountStore.accountForId('muse-ui-v3-isolated-account');
    account.syncState = 'ok';
    account.syncError = null;
    m.AccountStore.trigger();
    m.OnlineStatusStore._offlineProcesses = {};
    m.OnlineStatusStore.trigger();
    m.FolderSyncProgressStore._statesByAccount['muse-ui-v3-isolated-account'] = {
      INBOX: { busy: true, scanProgress: 0.2, bodyProgress: 0 },
    };
    m.FolderSyncProgressStore.trigger();
  });
  await expect(mainWindow.locator('.mw-sync-state')).toContainText('邮箱同步中');
  await mainWindow.screenshot({
    path: path.join(visualDir, '11-sync-normal-1280x800.png'),
    scale: 'css',
  });

  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const account = m.AccountStore.accountForId('muse-ui-v3-isolated-account');
    account.syncState = 'sync_error';
    account.syncError = { error: 'Synthetic sync failure for visual review' };
    m.FolderSyncProgressStore._statesByAccount['muse-ui-v3-isolated-account'] = {
      INBOX: { busy: false, scanProgress: 1, bodyProgress: 1 },
    };
    m.AccountStore.trigger();
    m.FolderSyncProgressStore.trigger();
  });
  await expect(mainWindow.locator('.mw-sync-state')).toContainText('同步失败');
  await mainWindow.getByRole('button', { name: '同步失败' }).click();
  const syncDetails = mainWindow.getByRole('dialog', { name: '邮箱同步详情' });
  await expect(syncDetails).toBeVisible();
  await expect(syncDetails).toContainText('Synthetic sync failure for visual review');
  await expect(mainWindow.locator('.notifications .notification.error')).toBeHidden();
  await mainWindow.screenshot({
    path: path.join(visualDir, '12-sync-error-1280x800.png'),
    scale: 'css',
  });
  const syncErrorPng = fs.readFileSync(path.join(visualDir, '12-sync-error-1280x800.png'));
  const syncErrorCapture = {
    width: syncErrorPng.readUInt32BE(16),
    height: syncErrorPng.readUInt32BE(20),
  };
  expect(syncErrorCapture).toEqual({ width: 1280, height: 800 });
  await mainWindow.getByRole('button', { name: '同步失败' }).click();

  await setSyntheticSyncState('ok');
  await mainWindow.locator('.thread-list .list-item').first().click();
  const measurements = await mainWindow.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector(selector) as HTMLElement | null;
      return element
        ? {
            width: element.getBoundingClientRect().width,
            height: element.getBoundingClientRect().height,
          }
        : null;
    };
    const selected = document.querySelector(
      '.thread-list .list-item.selected, .thread-list .list-item.focused'
    ) as HTMLElement | null;
    const unread = document.querySelector(
      '.thread-list .list-item.unread .muse-unread-dot'
    ) as HTMLElement | null;
    const firstRow = document.querySelector('.thread-list .list-item') as HTMLElement | null;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      toolbar: rect('.muse-workbench-toolbar'),
      rail: rect('.nav-rail'),
      folder: rect('.column-RootSidebar'),
      list: rect('.column-ThreadList'),
      reader: rect('.column-MessageList'),
      side: rect('.column-MessageListSidebar'),
      row: firstRow ? getComputedStyle(firstRow).height : null,
      groupHeading: firstRow?.querySelector('.muse-time-group-heading')
        ? getComputedStyle(firstRow.querySelector('.muse-time-group-heading')!).height
        : null,
      selectedBg: selected ? getComputedStyle(selected).backgroundColor : null,
      selectedBefore: selected ? getComputedStyle(selected, '::before').backgroundColor : null,
      unreadDotVisible: Boolean(unread),
      noHorizontalOverflow:
        document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      rowCount: document.querySelectorAll('.thread-list .list-item').length,
    };
  });
  fs.writeFileSync(
    path.join(visualDir, 'computed-layout-and-list.json'),
    JSON.stringify(
      {
        fixtureCounts,
        scrollMeasure,
        wideLayout,
        closedSidebarLayout,
        syncErrorCapture,
        iconMeasure,
        measurements,
      },
      null,
      2
    )
  );
  expect(measurements.toolbar?.height).toBeCloseTo(48, 0);
  expect(Number.parseFloat(measurements.row || '0')).toBeCloseTo(76, 0);
  expect(measurements.noHorizontalOverflow).toBe(true);
  expect(measurements.rowCount).toBeGreaterThan(0);
  expect(measurements.selectedBg).toBe('rgb(232, 240, 254)');
  expect(measurements.selectedBefore).toBe('rgb(36, 87, 197)');
});
