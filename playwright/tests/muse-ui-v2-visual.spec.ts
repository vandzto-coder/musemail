import { test, expect, ElectronApplication, Page } from '@playwright/test';
import { _electron as electron } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { APP_ROOT } from '../helpers';

const accountId = 'muse-ui-v2-isolated-account';
const appPath = path.resolve(__dirname, '../../app');
const virtualStorePath = path.join(
  appPath,
  'internal_packages/account-sidebar/lib/muse-virtual-directory-store.ts'
);
const threadListStorePath = path.join(
  appPath,
  'internal_packages/thread-list/lib/thread-list-store.ts'
);

let electronApp: ElectronApplication;
let mainWindow: Page;
let configDir = '';
const visualDir = path.resolve(
  __dirname,
  '../../artifacts/MuseWorkbench-ui-v2-shell-win32-x64/visual-acceptance'
);

test.beforeAll(async () => {
  fs.mkdirSync(visualDir, { recursive: true });
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-workbench-ui-v2-isolated-'));
  const account = {
    id: accountId,
    metadata: [],
    name: 'Isolated UI Fixture',
    provider: 'imap',
    emailAddress: 'fixture@muse-workbench.test',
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
    aliases: [],
    syncState: 'invalid',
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
  const recordWindowErrors = (page: Page) => {
    page.on('pageerror', (error) => console.error('[ui-v2 renderer]', error.stack || error));
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('[ui-v2 console]', message.text());
    });
  };
  electronApp.on('window', recordWindowErrors);
  electronApp.windows().forEach(recordWindowErrors);

  const start = Date.now();
  while (!mainWindow && Date.now() - start < 20_000) {
    for (const page of electronApp.windows()) {
      try {
        const settingsRaw = new URL(page.url()).searchParams.get('loadSettings');
        const settings = settingsRaw ? JSON.parse(decodeURIComponent(settingsRaw)) : {};
        if (
          settings.windowType === 'default' &&
          (await page.locator('.muse-workbench-toolbar').count())
        ) {
          mainWindow = page;
          break;
        }
      } catch {
        // Wait for the application window and Muse package activation.
      }
    }
    if (!mainWindow) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!mainWindow) {
    const windows = await Promise.all(
      electronApp.windows().map(async (page) => ({
        url: page.url(),
        title: await page.title().catch(() => ''),
        body: await page
          .locator('body')
          .innerText()
          .catch(() => ''),
      }))
    );
    console.error('[ui-v2 windows]', JSON.stringify(windows));
    throw new Error('Isolated Muse Workbench main window did not load.');
  }

  await mainWindow.evaluate(
    ({ storePath, threadStorePath, fixtureAccountId }) => {
      const m = (window as any).$m;
      const { Folder, Message, Thread, Contact, MailboxPerspective } = m;
      const categories = [
        new Folder({
          id: 'fixture-inbox',
          accountId: fixtureAccountId,
          role: 'inbox',
          path: 'INBOX',
          localStatus: {},
        }),
        new Folder({
          id: 'fixture-sent',
          accountId: fixtureAccountId,
          role: 'sent',
          path: 'Sent',
          localStatus: {},
        }),
        new Folder({
          id: 'fixture-midas',
          accountId: fixtureAccountId,
          role: 'user',
          path: 'Midas',
          localStatus: {},
        }),
        new Folder({
          id: 'fixture-hy',
          accountId: fixtureAccountId,
          role: 'user',
          path: 'H.Y',
          localStatus: {},
        }),
      ];
      const categoryStore = m.CategoryStore;
      categoryStore._categoryCache[fixtureAccountId] = Object.fromEntries(
        categories.map((c: any) => [c.id, c])
      );
      categoryStore._standardCategories[fixtureAccountId] = categories.slice(0, 2);
      categoryStore._userCategories[fixtureAccountId] = categories.slice(2);

      const sender = new Contact({
        accountId: fixtureAccountId,
        name: 'Sample Customer',
        email: 'sender@muse-workbench.test',
      });
      const self = new Contact({
        accountId: fixtureAccountId,
        name: 'Rahm',
        email: 'fixture@muse-workbench.test',
      });
      const message = new Message({
        id: 'muse-ui-v2-fixture-message',
        headerMessageId: '<muse-ui-v2-fixture@example.test>',
        threadId: 'muse-ui-v2-fixture-thread',
        accountId: fixtureAccountId,
        from: [sender],
        to: [self],
        cc: [],
        bcc: [],
        replyTo: [],
        subject: '隔离测试邮件：项目规格确认',
        snippet: '仅用于界面验收的合成摘要，不含真实业务数据。',
        body: '<p>这是隔离测试环境中的合成邮件正文。</p><p>用于检查阅读布局和单封回复。</p>',
        date: new Date('2026-12-20T08:30:00Z'),
        files: [],
        draft: false,
        unread: true,
      });
      const realThread: any = new Thread({
        id: 'muse-ui-v2-fixture-thread',
        accountId: fixtureAccountId,
        subject: message.subject,
        snippet: message.snippet,
        unread: true,
        starred: false,
        attachmentCount: 0,
        firstMessageTimestamp: message.date,
        lastMessageReceivedTimestamp: message.date,
        lastMessageSentTimestamp: message.date,
        participants: [sender, self],
        categories: [categories[0]],
      });
      const row: any = new Thread(realThread);
      row.__messages = [message];
      const unreadMessage = new Message({
        id: 'muse-ui-v2-fixture-unread-message',
        headerMessageId: '<muse-ui-v2-unread@example.test>',
        threadId: 'muse-ui-v2-fixture-unread-thread',
        accountId: fixtureAccountId,
        from: [sender],
        to: [self],
        cc: [],
        bcc: [],
        replyTo: [],
        subject: '未读邮件 · 待确认参数',
        snippet: '第二封合成邮件，用于验证未读行样式。',
        date: new Date('2026-12-19T08:30:00Z'),
        files: [],
        draft: false,
        unread: true,
      });
      const unreadRow: any = new Thread({
        id: 'muse-ui-v2-fixture-unread-thread',
        accountId: fixtureAccountId,
        subject: unreadMessage.subject,
        snippet: unreadMessage.snippet,
        unread: true,
        starred: false,
        attachmentCount: 0,
        firstMessageTimestamp: unreadMessage.date,
        lastMessageReceivedTimestamp: unreadMessage.date,
        lastMessageSentTimestamp: unreadMessage.date,
        participants: [sender, self],
        categories: [categories[0]],
      });
      unreadRow.__messages = [unreadMessage];

      const virtualStore = require(storePath).default;
      virtualStore._data = {
        virtualRoots: [
          {
            id: 'fixture-inbox-customers',
            name: '客户项目',
            accountId: fixtureAccountId,
            realFolderId: 'fixture-inbox',
            realFolderRole: 'inbox',
            realFolderPath: 'INBOX',
            kind: 'customer',
            museMailIds: ['fixture-mail-1'],
            children: [
              {
                id: 'fixture-micro',
                name: 'Micro Consulting',
                kind: 'customer',
                museMailIds: ['fixture-mail-1'],
                children: [
                  {
                    id: 'fixture-brendan',
                    name: 'Brendan 消防泵试产',
                    kind: 'project',
                    museMailIds: ['fixture-mail-1'],
                  },
                  {
                    id: 'fixture-shanu',
                    name: 'Shanu PO81999',
                    kind: 'project',
                    museMailIds: ['fixture-mail-1'],
                  },
                ],
              },
            ],
          },
          {
            id: 'fixture-midas-root',
            name: 'Midas 项目',
            accountId: fixtureAccountId,
            realFolderId: 'fixture-midas',
            realFolderPath: 'Midas',
            kind: 'project',
            museMailIds: ['fixture-mail-1'],
            children: [
              {
                id: 'fixture-midas-project',
                name: 'Midas 显示模组',
                kind: 'project',
                museMailIds: ['fixture-mail-1'],
              },
              {
                id: 'fixture-midas-category',
                name: '工程资料',
                kind: 'category',
                museMailIds: ['fixture-mail-1'],
              },
            ],
          },
          {
            id: 'fixture-hy-root',
            name: 'H.Y 项目',
            accountId: fixtureAccountId,
            realFolderId: 'fixture-hy',
            realFolderPath: 'H.Y',
            kind: 'project',
            museMailIds: ['fixture-mail-1'],
            children: [
              {
                id: 'fixture-hy-project',
                name: 'H.Y 7.5 inch 样品',
                kind: 'project',
                museMailIds: ['fixture-mail-1'],
              },
            ],
          },
        ],
        mailMappings: [{ museMailId: 'fixture-mail-1', localMessageId: message.id }],
      };
      virtualStore._legacyData = virtualStore._data;
      virtualStore._binding = {
        mailbox_key: 'fixture-workbench-mailbox',
        account_id: fixtureAccountId,
      };
      virtualStore._snapshot = {
        manifest: {
          mailbox_key: 'fixture-workbench-mailbox',
          revision: 1,
          updated_at: '2026-12-20T10:32:00Z',
        },
        customers: [
          {
            customer_id: 'fixture-customer',
            name: '合成客户',
          },
        ],
        projects: [
          {
            project_id: 'fixture-project',
            customer_id: 'fixture-customer',
            title: '合成显示模组项目',
            status: '等待确认',
          },
        ],
        mail_links: [
          {
            mail_key: 'fixture-mail-key',
            project_ids: ['fixture-project'],
            summary: '合成业务摘要，仅用于视觉验收。',
            todo: '确认样品参数',
            deadline: '2026-12-23',
          },
        ],
        directories: [],
        dir_aliases: [],
        tombstones: [],
        mail_aliases: [],
        snapshotDigest: 'synthetic-ui-v2-fixture',
      };
      virtualStore._matches = [
        { mail_key: 'fixture-mail-key', local_message_id: message.id, status: 'exact' },
      ];
      virtualStore._runRematch = () => Promise.resolve();
      virtualStore.trigger();
      categoryStore.trigger();

      const perspective = MailboxPerspective.forCategory(categories[0]);
      m.FocusedPerspectiveStore._current = perspective;
      m.FocusedPerspectiveStore.trigger();

      const threadListStore = require(threadStorePath).default;
      const kit = require('mailspring-component-kit');
      const dataSource = new kit.ListTabular.DataSource.DumbArrayDataSource();
      dataSource.setItems([row, unreadRow]);
      threadListStore._dataSource?.cleanup();
      threadListStore._dataSource = dataSource;
      threadListStore.trigger();

      const messageStore = m.MessageStore;
      messageStore._fetchFromCache = function () {
        this._thread = row;
        this._items = [message];
        this._itemsLoading = false;
        this._showingHiddenItems = false;
        this._itemsExpanded = { [message.id]: 'default' };
        this.trigger();
        return Promise.resolve();
      };
      // Keep the synthetic unread marker stable while the real reader is rendered.
      messageStore._markAsRead = () => undefined;
      const originalDatabaseFind = m.DatabaseStore.find;
      m.DatabaseStore.find = function (model: any, id: string, ...args: any[]) {
        if (model === Thread && id === realThread.id) return Promise.resolve(realThread);
        return originalDatabaseFind.call(this, model, id, ...args);
      };
      (window as any).__museWorkbenchUiFixture = {
        message,
        row,
        realThread,
        unreadMessage,
        unreadRow,
        categories,
        storePath,
      };
    },
    {
      storePath: virtualStorePath,
      threadStorePath: threadListStorePath,
      fixtureAccountId: accountId,
    }
  );

  await expect(mainWindow.locator('.thread-list .list-item')).toHaveCount(2, { timeout: 15_000 });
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
  // Electron's renderer rounds the viewport one CSS pixel above the requested height on
  // this Windows build; the one-pixel correction keeps the rendered capture at the requested size.
  const rendererWidth = width === 1280 ? width - 1 : width;
  const rendererHeight = height;
  await mainWindow.setViewportSize({ width: rendererWidth, height: rendererHeight });
  await mainWindow.evaluate(() => window.dispatchEvent(new Event('resize')));
  // The native BrowserWindow may retain the previous wider minimum until the responsive
  // WorkspaceStore update has rerendered the sheet. Apply the logical viewport a second time.
  await mainWindow.waitForTimeout(100);
  await mainWindow.setViewportSize({ width: rendererWidth, height: rendererHeight });
  await expect.poll(() => mainWindow.evaluate(() => window.innerWidth)).toBe(width);
  await mainWindow.waitForTimeout(250);
}

test('production workspace shell visual acceptance, computed styles and isolated screenshots', async () => {
  await resizeTo(1536, 816);
  await mainWindow.locator('.thread-list .list-item').first().click();
  await expect(mainWindow.locator('#message-list .message-subject')).toContainText('项目规格确认');
  await mainWindow.waitForTimeout(350);
  const businessToggle = mainWindow.getByRole('button', { name: '显示或隐藏 Muse 业务信息' });
  if ((await businessToggle.getAttribute('aria-pressed')) === 'true') {
    await businessToggle.click();
  }
  await expect(businessToggle).toHaveAttribute('aria-pressed', 'false');
  await mainWindow.screenshot({
    path: path.join(visualDir, '01-inbox-selected-1536x816.png'),
    scale: 'css',
  });
  await businessToggle.click();
  await expect(businessToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(mainWindow.locator('.column-MessageListSidebar')).toBeVisible();
  await expect(mainWindow.getByText('合成显示模组项目', { exact: true })).toBeVisible();
  await expect(mainWindow.getByText(/快照更新于/)).toBeVisible();
  await mainWindow.screenshot({
    path: path.join(visualDir, '02-business-sidebar-1536x816.png'),
    scale: 'css',
  });

  const expandFolder = async (name: string) => {
    const nameNode = mainWindow.getByText(name, { exact: true });
    const treeItem = nameNode.locator('xpath=ancestor::*[@role="treeitem"][1]');
    await treeItem.locator('.disclosure-triangle').click();
  };
  await expandFolder('Inbox');
  await expandFolder('客户项目');
  await expandFolder('Midas');
  await expandFolder('Midas 项目');
  await expandFolder('H.Y');
  await expandFolder('H.Y 项目');
  await mainWindow.waitForTimeout(200);
  await mainWindow.screenshot({
    path: path.join(visualDir, '03-midas-hy-expanded-1536x816.png'),
    scale: 'css',
  });

  const computed = await mainWindow.evaluate(() => {
    const toolbar = document.querySelector('.muse-workbench-toolbar') as HTMLElement;
    const rail = document.querySelector('.nav-rail') as HTMLElement;
    const folder = document.querySelector('.account-sidebar .muse-virtual-folder') as HTMLElement;
    const selected = document.querySelector(
      '.thread-list .list-item.selected, .thread-list .list-item.focused'
    ) as HTMLElement;
    const unreadSubject = Array.from(document.querySelectorAll('.thread-list .subject')).find(
      (element) => element.textContent?.includes('未读邮件')
    ) as HTMLElement;
    const fontNode = document.querySelector('.thread-list .subject') as HTMLElement;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      toolbarHeight: toolbar ? getComputedStyle(toolbar).height : null,
      navWidth: rail ? getComputedStyle(rail).width : null,
      folderRowHeight: folder ? getComputedStyle(folder).height : null,
      selectedBackground: selected ? getComputedStyle(selected).backgroundColor : null,
      selectedIndicator: selected ? getComputedStyle(selected, '::before').backgroundColor : null,
      unreadFontWeight: unreadSubject ? getComputedStyle(unreadSubject).fontWeight : null,
      listFont: fontNode ? getComputedStyle(fontNode).fontFamily : null,
      listFontSize: fontNode ? getComputedStyle(fontNode).fontSize : null,
      virtualMarker: folder
        ? getComputedStyle(folder.querySelector('.icon') as Element, '::after').backgroundColor
        : null,
      sideWidth: (
        document.querySelector('.column-MessageListSidebar') as HTMLElement | null
      )?.getBoundingClientRect().width,
    };
  });
  fs.writeFileSync(
    path.join(visualDir, 'computed-styles-1536.json'),
    JSON.stringify(computed, null, 2)
  );
  expect(Math.abs(parseFloat(computed.toolbarHeight || '0') - 48)).toBeLessThan(0.1);
  expect(Math.abs(parseFloat(computed.navWidth || '0') - 48)).toBeLessThan(0.1);
  expect(Math.abs(parseFloat(computed.folderRowHeight || '0') - 30)).toBeLessThan(0.1);
  expect(computed.selectedBackground).toBe('rgb(232, 240, 254)');
  expect(computed.selectedIndicator).toBe('rgb(36, 87, 197)');
  expect(computed.virtualMarker).toBe('rgb(36, 87, 197)');

  const list = mainWindow.locator('.thread-list');
  await list.screenshot({ path: path.join(visualDir, '07-selected-and-unread-mail-rows.png') });

  await resizeTo(1280, 800);
  await mainWindow.screenshot({
    path: path.join(visualDir, '04-sidebar-closed-1280x800.png'),
    clip: { x: 0, y: 0, width: 1280, height: 800 },
    scale: 'css',
  });
  const layout1280Default = await mainWindow.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    columns: Object.fromEntries(
      [
        '.nav-rail',
        '.column-RootSidebar',
        '.column-ThreadList',
        '.column-MessageList',
        '.column-MessageListSidebar',
      ].map((selector) => {
        const element = document.querySelector(selector) as HTMLElement;
        return [
          selector,
          element
            ? getComputedStyle(element).display === 'none'
              ? 0
              : element.getBoundingClientRect().width
            : 0,
        ];
      })
    ),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }));
  fs.writeFileSync(
    path.join(visualDir, 'computed-layout-1280.json'),
    JSON.stringify(layout1280Default, null, 2)
  );
  expect(layout1280Default.width).toBe(1280);
  expect(layout1280Default.columns['.nav-rail']).toBeCloseTo(48, 0);
  expect(layout1280Default.columns['.column-RootSidebar']).toBeCloseTo(220, 0);
  expect(layout1280Default.columns['.column-ThreadList']).toBe(300);
  expect(layout1280Default.columns['.column-MessageList']).toBeCloseTo(712, 0);
  expect(layout1280Default.columns['.column-MessageListSidebar']).toBe(0);
  expect(layout1280Default.horizontalOverflow).toBe(false);
  await mainWindow.getByRole('button', { name: '显示或隐藏 Muse 业务信息' }).click();
  await expect(mainWindow.locator('.column-MessageListSidebar')).toBeVisible();
  await expect
    .poll(() =>
      mainWindow.evaluate(() =>
        Math.round(
          document.querySelector('.column-MessageListSidebar')?.getBoundingClientRect().width || 0
        )
      )
    )
    .toBe(320);
  await mainWindow.screenshot({
    path: path.join(visualDir, '05-business-sidebar-overlay-1280x800.png'),
    clip: { x: 0, y: 0, width: 1280, height: 800 },
    scale: 'css',
  });
  await mainWindow.getByRole('button', { name: '显示或隐藏 Muse 业务信息' }).click();
  await mainWindow.getByRole('button', { name: '显示或隐藏目录' }).click();
  await mainWindow.screenshot({
    path: path.join(visualDir, '06-folder-tree-collapsed-reading.png'),
    clip: { x: 0, y: 0, width: 1280, height: 800 },
    scale: 'css',
  });

  const layout1280 = await mainWindow.evaluate(() => ({
    width: innerWidth,
    columns: Object.fromEntries(
      [
        '.nav-rail',
        '.column-RootSidebar',
        '.column-ThreadList',
        '.column-MessageList',
        '.column-MessageListSidebar',
      ].map((selector) => {
        const element = document.querySelector(selector) as HTMLElement;
        return [
          selector,
          element
            ? getComputedStyle(element).display === 'none'
              ? 0
              : element.getBoundingClientRect().width
            : 0,
        ];
      })
    ),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }));
  fs.writeFileSync(
    path.join(visualDir, 'computed-layout-1280-tree-collapsed.json'),
    JSON.stringify(layout1280, null, 2)
  );
  expect(layout1280.width).toBe(1280);
  expect(layout1280.horizontalOverflow).toBe(false);
});
