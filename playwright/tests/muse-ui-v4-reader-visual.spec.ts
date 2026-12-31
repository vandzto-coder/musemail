import { test, expect, ElectronApplication, Page } from '@playwright/test';
import { _electron as electron } from 'playwright';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { APP_ROOT, findComposer } from '../helpers';

const accountId = 'muse-ui-v4-isolated-account';
const selfAddress = 'fixture-user@muse-workbench.test';
const appPath = path.resolve(__dirname, '../../app');
const storePath = path.join(appPath, 'internal_packages/thread-list/lib/thread-list-store.ts');
const dataSourcePath = path.join(
  appPath,
  'internal_packages/thread-list/lib/thread-list-data-source.ts'
);
const uiUtilsPath = path.join(appPath, 'src/thread-list-ui-utils.ts');
const workbenchDataPath = path.join(
  appPath,
  'internal_packages/muse-workbench/lib/workbench-data.ts'
);
const virtualStorePath = path.join(
  appPath,
  'internal_packages/account-sidebar/lib/muse-virtual-directory-store.ts'
);
const sidebarStorePath = path.join(
  appPath,
  'internal_packages/account-sidebar/lib/sidebar-store.ts'
);
const visualDir = path.resolve(
  __dirname,
  '../../artifacts/MuseWorkbench-ui-v4-reader-win32-x64/visual-acceptance'
);
const snapshotSyncVisualDir = path.resolve(
  __dirname,
  '../../artifacts/MuseWorkbench-sync-review-round3/visual-acceptance'
);
const snapshotSyncStorePath = path.join(
  appPath,
  'internal_packages/muse-workbench/lib/muse-snapshot-sync-store.ts'
);
const snapshotSyncCoordinatorPath = path.join(
  appPath,
  'internal_packages/muse-workbench/lib/snapshot-sync.ts'
);

let electronApp: ElectronApplication;
let mainWindow: Page;
let configDir = '';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  fs.mkdirSync(visualDir, { recursive: true });
  fs.mkdirSync(snapshotSyncVisualDir, { recursive: true });
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-workbench-ui-v4-isolated-'));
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
    // Keep the isolated fake account out of the native mailsync process. The UI fixture supplies
    // its categories and Message records directly and must never show a connection error dialog.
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
  const recordErrors = (page: Page) => {
    page.on('pageerror', (error) => console.error('[ui-v4 renderer]', error.stack || error));
    page.on('dialog', (dialog) => {
      void dialog.dismiss().catch(() => undefined);
    });
  };
  electronApp.on('window', recordErrors);
  electronApp.windows().forEach(recordErrors);

  const started = Date.now();
  while (!mainWindow && Date.now() - started < 45_000) {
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
  if (!mainWindow) throw new Error('Isolated UI v4 main window did not load.');

  await mainWindow.evaluate(
    ({
      testAccountId,
      testSelfAddress,
      sourcePath,
      dataSourcePath: rowSourcePath,
      uiUtilsPath: presentationUtilsPath,
      directoryStorePath,
      sidebarStorePath: accountSidebarStorePath,
      workbenchDataPath: dataAdapterPath,
    }) => {
      const m = (window as any).$m;
      // The fixture deliberately has no reachable IMAP server. Keep its native sync error dialog
      // from blocking Playwright or appearing over the user's desktop; record that the isolated
      // app requested one so the test can fail if a workflow unexpectedly routes a mail action.
      const isolatedDialogErrors: unknown[] = [];
      (window as any).__museUiDialogErrors = isolatedDialogErrors;
      (window as any).AppEnv.showErrorDialog = (options: unknown) => {
        isolatedDialogErrors.push(options);
        return Promise.resolve();
      };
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
        id: 'fixture-v4-inbox',
        accountId: testAccountId,
        role: 'inbox',
        path: 'INBOX',
        localStatus: {},
      });
      const sent = new Folder({
        id: 'fixture-v4-sent',
        accountId: testAccountId,
        role: 'sent',
        path: 'Sent',
        localStatus: {},
      });
      const archive = new Folder({
        id: 'fixture-v4-archive',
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
        const threadId = sameConversation ? 'fixture-v4-thread-moti' : `fixture-v4-thread-${index}`;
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
          id: `fixture-v4-message-${index}`,
          headerMessageId: `<fixture-v4-${index}@muse-workbench.test>`,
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
          body:
            index === 40
              ? `<p>LONG-HTML-PART-1: Synthetic display module note.</p><p>LONG-HTML-PART-2: Confirm two samples and revised drawing.</p><p>LONG-HTML-PART-3: No real customer data.</p><p>Regards,<br>Fixture Sender<br>Fixture Company</p>${Array.from(
                  { length: 36 },
                  (_, part) =>
                    `<p>Fixture scroll segment ${part + 1}. Synthetic reader content only.</p>`
                ).join(
                  ''
                )}<blockquote class="gmail_quote"><p>Quoted layer 1: sample request.</p><blockquote class="gmail_quote"><p>Quoted layer 2: earlier price question.</p></blockquote></blockquote>`
              : `<p>Fixture body ${index}. No real customer or mailbox data.</p>`,
          date,
          files:
            index % 5 === 0
              ? [
                  new File({
                    id: `fixture-v4-file-${index}`,
                    messageId: `fixture-v4-message-${index}`,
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
            message.id !== 'fixture-v4-message-24' && message.id !== 'fixture-v4-message-25'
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
      const projectRows = makeVirtualRows(microIds, 'fixture-v4-micro-parent');
      const motiRows = makeVirtualRows(motiIds, 'fixture-v4-moti-project');
      const exactRows = makeVirtualRows(linkedIds, 'fixture-v4-all-exact');
      const mailKeyFor = (messageId: string) =>
        `fixture-v4-mail-key-${messages.findIndex((message) => message.id === messageId)}`;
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

      // The real InboxViewControls route is used, but its local database query is backed by this
      // isolated in-memory account so the test never opens a network mailbox.
      const workbenchData = require(dataAdapterPath);
      workbenchData.loadAllIncomingMessages = async () =>
        messages.filter(
          (message: any) => !message.from.some((contact: any) => contact.email === testSelfAddress)
        );

      const virtualStore = require(directoryStorePath).default;
      const mailLinks = messages.map((message: any, index: number) => ({
        mail_key: `fixture-v4-mail-key-${index}`,
        dir_ids:
          index < 6
            ? index === 5
              ? ['fixture-v4-moti-project', 'fixture-v4-brendan']
              : ['fixture-v4-moti-project']
            : index >= 6 && index < 16
              ? [index % 2 ? 'fixture-v4-shanu' : 'fixture-v4-brendan']
              : index === 30
                ? ['fixture-v4-moti-project', 'fixture-v4-shanu']
                : ['fixture-v4-inbox-root'],
        primary_dir_id:
          index < 6
            ? 'fixture-v4-moti-project'
            : index >= 6 && index < 16
              ? index % 2
                ? 'fixture-v4-shanu'
                : 'fixture-v4-brendan'
              : index === 30
                ? 'fixture-v4-moti-project'
                : 'fixture-v4-inbox-root',
        project_ids:
          index < 5
            ? ['fixture-v4-project-moti']
            : index === 5
              ? ['fixture-v4-project-moti', 'fixture-v4-project-brendan']
              : index >= 6 && index < 16
                ? [index % 2 ? 'fixture-v4-project-shanu' : 'fixture-v4-project-brendan']
                : index === 30
                  ? ['fixture-v4-project-moti', 'fixture-v4-project-shanu']
                  : [],
        customer_ids:
          index === 5
            ? ['fixture-v4-customer', 'fixture-v4-moti-customer']
            : index === 30
              ? ['fixture-v4-customer', 'fixture-v4-moti-customer']
              : index < 6
                ? ['fixture-v4-moti-customer']
                : index >= 6 && index < 16
                  ? ['fixture-v4-customer']
                  : [],
        direction: message.from.some((contact: any) => contact.email === testSelfAddress)
          ? 'out'
          : 'in',
        summary: index === 3 ? null : `Muse 合成摘要 ${index}`,
        todo: index === 5 ? '合成待确认数量' : null,
        deadline: index === 5 ? '2026-12-30' : null,
        urgent: index === 5,
      }));
      virtualStore._data = {
        virtualRoots: [
          {
            id: 'fixture-v4-inbox-root',
            name: 'Inbox 项目',
            accountId: testAccountId,
            realFolderId: inbox.id,
            realFolderRole: 'inbox',
            realFolderPath: 'INBOX',
            kind: 'system',
            museMailIds: [],
            children: [
              {
                id: 'fixture-v4-micro-parent',
                name: 'Micro Consulting',
                kind: 'customer',
                museMailIds: microIds.map(mailKeyFor),
                children: [
                  {
                    id: 'fixture-v4-brendan',
                    name: 'Brendan 合成项目',
                    kind: 'project',
                    museMailIds: microIds.filter((_, i) => i % 2 === 0).map(mailKeyFor),
                  },
                  {
                    id: 'fixture-v4-shanu',
                    name: 'Shanu 合成项目',
                    kind: 'project',
                    museMailIds: microIds.filter((_, i) => i % 2 === 1).map(mailKeyFor),
                  },
                ],
              },
            ],
          },
          {
            id: 'fixture-v4-moti-root',
            name: 'Moti Projects',
            accountId: testAccountId,
            realFolderId: archive.id,
            realFolderPath: '客户归档',
            kind: 'customer',
            museMailIds: [],
            children: [
              {
                id: 'fixture-v4-moti-project',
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
      virtualStore._binding = { mailbox_key: 'fixture-v4', account_id: testAccountId };
      virtualStore._snapshot = {
        manifest: {
          mailbox_key: 'fixture-v4',
          revision: 999,
          updated_at: new Date().toISOString(),
        },
        directories: [
          {
            dir_id: 'fixture-v4-inbox-root',
            parent_id: null,
            name: 'Inbox 项目',
            kind: 'system',
            order: 0,
            customer_id: null,
            project_id: null,
            mount: { role: 'inbox', path: 'INBOX' },
          },
          {
            dir_id: 'fixture-v4-micro-parent',
            parent_id: 'fixture-v4-inbox-root',
            name: 'Micro Consulting',
            kind: 'customer',
            order: 0,
            customer_id: 'fixture-v4-customer',
            project_id: null,
          },
          {
            dir_id: 'fixture-v4-brendan',
            parent_id: 'fixture-v4-micro-parent',
            name: 'Brendan 合成项目',
            kind: 'project',
            order: 0,
            customer_id: 'fixture-v4-customer',
            project_id: 'fixture-v4-project-brendan',
          },
          {
            dir_id: 'fixture-v4-shanu',
            parent_id: 'fixture-v4-micro-parent',
            name: 'Shanu 合成项目',
            kind: 'project',
            order: 1,
            customer_id: 'fixture-v4-customer',
            project_id: 'fixture-v4-project-shanu',
          },
          {
            dir_id: 'fixture-v4-moti-root',
            parent_id: null,
            name: 'Moti Projects',
            kind: 'customer',
            order: 1,
            customer_id: 'fixture-v4-moti-customer',
            project_id: null,
            mount: { path: '客户归档' },
          },
          {
            dir_id: 'fixture-v4-moti-project',
            parent_id: 'fixture-v4-moti-root',
            name: 'Moti 7.5 inch 样品',
            kind: 'project',
            order: 0,
            customer_id: 'fixture-v4-moti-customer',
            project_id: 'fixture-v4-project-moti',
          },
        ],
        customers: [
          {
            customer_id: 'fixture-v4-customer',
            name: 'Micro Consulting',
            last_contact_at: '2026-12-28T11:38:00+08:00',
          },
          {
            customer_id: 'fixture-v4-moti-customer',
            name: 'Moti Fixture',
            last_contact_at: '2026-12-27T09:12:00+08:00',
          },
        ],
        projects: [
          {
            project_id: 'fixture-v4-project-brendan',
            customer_id: 'fixture-v4-customer',
            title: 'Brendan 合成项目',
            status: '等待确认',
            po: 'PO-SYN-101',
            next_step: '确认样品数量',
            key_dates: {
              pmc: '2026-12-27',
              customer_promised: '2026-12-31',
              planned_ship: '2027-01-06',
              actual_ship: null,
            },
          },
          {
            project_id: 'fixture-v4-project-shanu',
            customer_id: 'fixture-v4-customer',
            title: 'Shanu 合成项目',
            status: '处理中',
            po: 'PO-SYN-202',
            next_step: '准备修订资料',
            key_dates: { pmc: '2026-12-26' },
          },
          {
            project_id: 'fixture-v4-project-moti',
            customer_id: 'fixture-v4-moti-customer',
            title: 'Moti 7.5 inch 样品',
            status: '样品准备',
            po: 'PO-SYN-303',
            next_step: '确认样品数量',
            key_dates: { customer_promised: '2026-12-31', planned_ship: '2027-01-06' },
          },
        ],
        mail_links: mailLinks,
        dir_aliases: [],
        tombstones: [],
        mail_aliases: [],
        snapshotDigest: 'synthetic-ui-v4-only',
      };
      virtualStore._matches = messages
        .filter((message: any, index: number) => index !== 24 && index !== 25)
        .map((message: any, index: number) => ({
          mail_key: `fixture-v4-mail-key-${messages.indexOf(message)}`,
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
      const sidebarStore = require(accountSidebarStorePath).default;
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
            : perspective?.virtualFolderId === 'fixture-v4-moti-project'
              ? rowSets.motiRows
              : perspective?.virtualFolderId === 'fixture-v4-micro-parent'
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
      // Setup above is synthetic and bypasses the normal saved-perspective bootstrap. Mark the
      // store initialized so a late CategoryStore fixture refresh cannot restore an old Inbox.
      m.FocusedPerspectiveStore._initialized = true;
      AppEnv.savedState.sidebarAccountIds = [testAccountId];
      m.FocusedPerspectiveStore.trigger();
      store._listFilter = 'all';
      installRows(rowSets.nativeRows);

      const messageStore = m.MessageStore;
      messageStore._fetchFromCache = function (id: string) {
        const focused = m.FocusedContentStore.focused('thread');
        const targetId = id || focused?.id;
        const row = targetId
          ? rowSets.nativeRows
              .concat(rowSets.allIncomingRows, rowSets.projectRows, rowSets.motiRows)
              .find((candidate: any) => candidate.id === targetId)
          : null;
        if (!row || (focused && focused.id !== row.id)) {
          this._thread = null;
          this._items = [];
          this._itemsLoading = Boolean(focused);
          this._itemsExpanded = {};
          this.trigger();
          return Promise.resolve();
        }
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
      (window as any).__museUiV4 = {
        rowSets,
        installRows,
        inboxPerspective,
        exactRows,
        virtualStore,
        sidebarStore,
        threadListStore: store,
      };
    },
    {
      testAccountId: accountId,
      testSelfAddress: selfAddress,
      sourcePath: storePath,
      dataSourcePath,
      uiUtilsPath,
      directoryStorePath: virtualStorePath,
      sidebarStorePath,
      workbenchDataPath,
    }
  );

  await expect(mainWindow.locator('.thread-list .list-item').first()).toBeVisible({
    timeout: 15_000,
  });
});

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.close();
    } catch {
      // A startup failure may already have exited the isolated Electron process.
    }
  }
  const tempRoot = path.resolve(os.tmpdir()) + path.sep;
  if (configDir && path.resolve(configDir).startsWith(tempRoot) && fs.existsSync(configDir)) {
    fs.rmSync(configDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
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
    const fixture = (window as any).__museUiV4;
    fixture.installRows(fixture.rowSets[rowSetKey]);
  }, key);
  await expect(mainWindow.locator('.thread-list .list-item').first()).toBeVisible();
}

async function expandTreeItem(name: string) {
  const label = mainWindow.getByText(name, { exact: true }).first();
  await expect(label).toBeVisible();
  const treeItem = label.locator('xpath=ancestor::*[@role="treeitem"][1]');
  if ((await treeItem.getAttribute('aria-expanded')) === 'true') return;
  await mainWindow.evaluate((itemName) => {
    const store = (window as any).__museUiV4.sidebarStore;
    const visit = (items: any[]): any => {
      for (const item of items) {
        if (item.name === itemName && item.children?.length) return item;
        const child = visit(item.children || []);
        if (child) return child;
      }
      return null;
    };
    const sections = [store.standardSection(), ...store.userSections()];
    const item = sections.map((section: any) => visit(section.items)).find(Boolean);
    if (!item) throw new Error(`Sidebar fixture does not contain ${itemName}.`);
    item.onCollapseToggled?.(item);
  }, name);
  await expect(treeItem).toHaveAttribute('aria-expanded', 'true');
}

async function selectVirtualFolder(name: string, directoryId: string, expectedRows: number) {
  const item = mainWindow
    .locator('.account-sidebar .outline-view .item.muse-virtual-folder')
    .filter({ hasText: name })
    .first();
  await expect(item).toBeVisible();
  // Drive FocusedPerspectiveStore and its production listeners with the rendered virtual node.
  await mainWindow.evaluate(
    ({ accountId: testAccountId, virtualDirectoryId }) => {
      const m = (window as any).$m;
      const roots = (window as any).__museUiV4.virtualStore.data().virtualRoots;
      let found: any = null;
      const visit = (nodes: any[], root: any) => {
        for (const node of nodes) {
          if (node.id === virtualDirectoryId) found = { node, root };
          if (node.children?.length) visit(node.children, root);
        }
      };
      roots.forEach((root: any) => visit([root], root));
      if (!found) throw new Error(`Synthetic virtual directory ${virtualDirectoryId} is missing.`);
      const resolved = (window as any).__museUiV4.virtualStore.resolve(
        found.node.museMailIds || []
      );
      const perspective = m.MailboxPerspective.forMuseVirtualDirectory(
        testAccountId,
        found.root.realFolderId,
        found.node.id,
        found.node.name,
        resolved.messageIds
      );
      m.Actions.focusMailboxPerspective(perspective);
    },
    { accountId, virtualDirectoryId: directoryId }
  );
  await expect
    .poll(() =>
      mainWindow.evaluate(
        () => (window as any).$m.FocusedPerspectiveStore.current().virtualFolderId
      )
    )
    .toBe(directoryId);
  await expect.poll(() => mainWindow.locator('.thread-list .list-item').count()).toBe(expectedRows);
}

async function selectRealFolder(name: string) {
  const label = mainWindow.getByText(name, { exact: true }).first();
  await expect(label).toBeVisible();
  await mainWindow.evaluate((folderName) => {
    const m = (window as any).$m;
    const role = folderName === 'Inbox' ? 'inbox' : folderName === 'Sent' ? 'sent' : null;
    if (!role) throw new Error(`Unsupported synthetic real folder: ${folderName}`);
    const accountIds = m.FocusedPerspectiveStore.current().accountIds;
    const categories = accountIds.map((id: string) => m.CategoryStore.getCategoryByRole(id, role));
    m.Actions.focusMailboxPerspective(m.MailboxPerspective.forCategories(categories));
  }, name);
  await expect
    .poll(() =>
      mainWindow.evaluate(
        () => (window as any).$m.FocusedPerspectiveStore.current().virtualFolderId || null
      )
    )
    .toBeNull();
}

async function assertReaderSelection(expectedVirtual = false) {
  await expect
    .poll(() =>
      mainWindow.evaluate(() => {
        const m = (window as any).$m;
        const perspective = m.FocusedPerspectiveStore.current();
        const focused = m.FocusedContentStore.focused('thread');
        const thread = m.MessageStore.thread();
        const items = m.MessageStore.items();
        const rendered = Array.from(
          document.querySelectorAll('#message-list [data-message-id]')
        ).map((element: any) => element.getAttribute('data-message-id'));
        return {
          perspectiveId: perspective.virtualFolderId || null,
          focusedId: focused?.id || null,
          focusedMessageId: focused?.virtualMessageId || null,
          threadId: thread?.id || null,
          threadMessageId: thread?.virtualMessageId || null,
          threadFolderId: thread?.virtualFolderId || null,
          itemIds: items.map((item: any) => item.id),
          rendered,
        };
      })
    )
    .toMatchObject({
      focusedId: expect.any(String),
      threadId: expect.any(String),
      itemIds: expect.arrayContaining([expect.any(String)]),
    });
  const state = await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const focused = m.FocusedContentStore.focused('thread');
    const thread = m.MessageStore.thread();
    const items = m.MessageStore.items();
    const rendered = Array.from(document.querySelectorAll('#message-list [data-message-id]')).map(
      (element: any) => element.getAttribute('data-message-id')
    );
    return {
      focusedId: focused?.id || null,
      focusedMessageId: focused?.virtualMessageId || null,
      threadId: thread?.id || null,
      threadMessageId: thread?.virtualMessageId || null,
      threadFolderId: thread?.virtualFolderId || null,
      itemIds: items.map((item: any) => item.id),
      rendered,
    };
  });
  expect(state.focusedId).toBe(state.threadId);
  expect(state.rendered.every((id) => state.itemIds.includes(id))).toBe(true);
  if (expectedVirtual) {
    expect(state.focusedMessageId).toBeTruthy();
    expect(state.threadMessageId).toBe(state.focusedMessageId);
    expect(state.itemIds).toEqual([state.focusedMessageId]);
    expect(state.rendered).toEqual([state.focusedMessageId]);
    expect(state.threadFolderId).toBe(
      await mainWindow.evaluate(
        () => (window as any).$m.FocusedPerspectiveStore.current().virtualFolderId
      )
    );
  }
  return state;
}

test('production list UI v4 renders 126 synthetic messages, controls, directions and fixed-row scroll safely', async () => {
  test.setTimeout(120_000);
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
    const rows = (window as any).__museUiV4.rowSets;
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

  await mainWindow.locator('.thread-list .list-item').first().click();
  await assertReaderSelection();
  const focusedThreadId = () =>
    mainWindow.evaluate(() => (window as any).$m.FocusedContentStore.focused('thread')?.id || null);
  const firstFocusedThreadId = await focusedThreadId();
  expect(firstFocusedThreadId).toBeTruthy();
  await mainWindow.keyboard.press('ArrowDown');
  await expect.poll(focusedThreadId).not.toBe(firstFocusedThreadId);
  await mainWindow.keyboard.press('ArrowUp');
  await expect.poll(focusedThreadId).toBe(firstFocusedThreadId);
  await assertReaderSelection();
  const selectedRowId = await focusedThreadId();
  const selectedVisual = await mainWindow.evaluate((id) => {
    const row = document.getElementById(`list-item-${id}`) as HTMLElement | null;
    return row
      ? {
          className: row.className,
          selectedBg: getComputedStyle(row).backgroundColor,
          selectedBefore: getComputedStyle(row, '::before').backgroundColor,
        }
      : null;
  }, selectedRowId);
  expect(selectedVisual?.className).toMatch(/selected|focused/);
  expect(selectedVisual?.selectedBg).toBe('rgb(232, 240, 254)');
  expect(selectedVisual?.selectedBefore).toBe('rgb(36, 87, 197)');
  await mainWindow.locator(`#list-item-${selectedRowId}`).screenshot({
    path: path.join(visualDir, 'selected-mail-row.png'),
  });
  await mainWindow
    .locator('.thread-list .list-item.unread')
    .first()
    .screenshot({
      path: path.join(visualDir, 'unread-mail-row.png'),
    });
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '01-inbox-1536x816.png'),
    scale: 'css',
  });
  await expect(mainWindow.locator('.mw-sync-state')).toContainText('同步完成');
  await expect(mainWindow.getByTestId('muse-snapshot-sync-status')).toBeVisible();
  await mainWindow.screenshot({
    path: path.join(visualDir, '19-mailbox-sync-complete-and-separate-muse-status-1536x816.png'),
    scale: 'css',
  });

  await mainWindow.getByRole('tab', { name: '全部来信' }).click();
  await expect(mainWindow.getByRole('tab', { name: '全部来信' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect
    .poll(() =>
      mainWindow.evaluate(() => (window as any).__museUiV4.threadListStore.dataSource().count())
    )
    .toBeGreaterThan(80);
  await mainWindow.locator('.thread-list .list-item').first().click();
  const allIncomingIdentity = await assertReaderSelection(true);
  expect(allIncomingIdentity.itemIds).toEqual(['fixture-v4-message-0']);
  await expect(
    mainWindow.frameLocator('#message-list .message-iframe-container iframe').locator('body')
  ).toContainText('Fixture body 0');
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '02-all-incoming-1536x816.png'),
    scale: 'css',
  });

  await expandTreeItem('Inbox');
  await expandTreeItem('Inbox 项目');
  await selectVirtualFolder('Micro Consulting', 'fixture-v4-micro-parent', 10);
  await mainWindow.locator('.thread-list .list-item').first().click();
  const microIdentity = await assertReaderSelection(true);
  expect(microIdentity.itemIds).toEqual(['fixture-v4-message-6']);
  await expect(
    mainWindow.frameLocator('#message-list .message-iframe-container iframe').locator('body')
  ).toContainText('Fixture body 6');
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '03-micro-consulting-projects-1536x816.png'),
    scale: 'css',
  });

  // Switch Micro Consulting → Moti through the actual directory tree. The reader must clear
  // before the next row is selected, so the previous project's Message is no longer actionable.
  await expandTreeItem('客户归档');
  await expandTreeItem('Moti Projects');
  await selectVirtualFolder('Moti 7.5 inch 样品', 'fixture-v4-moti-project', 4);
  const beforeMotiSelection = await mainWindow.evaluate(() => ({
    currentThreadId: (window as any).$m.MessageStore.thread()?.id || null,
    loadedIds: (window as any).$m.MessageStore.items().map((item: any) => item.id),
  }));
  expect(beforeMotiSelection.currentThreadId).toBeNull();
  expect(beforeMotiSelection.loadedIds).toEqual([]);
  await mainWindow.locator('.thread-list .list-item').first().click();
  const motiIdentity = await assertReaderSelection(true);
  expect(motiIdentity.itemIds).toEqual(['fixture-v4-message-0']);
  await expect(
    mainWindow.frameLocator('#message-list .message-iframe-container iframe').locator('body')
  ).toContainText('Fixture body 0');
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

  const readingBusinessStrip = mainWindow.locator('#message-list .muse-reading-business');
  await expect(readingBusinessStrip).toContainText('Moti Fixture');
  await expect(readingBusinessStrip).toContainText('样品准备');
  await expect(readingBusinessStrip).toContainText('本封摘要');
  await mainWindow.screenshot({
    path: path.join(visualDir, '06-reading-business-strip-r2-fields-1536x816.png'),
    scale: 'css',
  });

  const multiProjectRowId = await mainWindow.evaluate(() => {
    const row = (window as any).__museUiV4.rowSets.motiRows.find(
      (item: any) => item.virtualMessageId === 'fixture-v4-message-5'
    );
    return row?.id || null;
  });
  expect(multiProjectRowId).toBeTruthy();
  await mainWindow.locator(`[id="list-item-${multiProjectRowId}"]`).click();
  const multiProjectIdentity = await assertReaderSelection(true);
  expect(multiProjectIdentity.itemIds).toEqual(['fixture-v4-message-5']);
  const multiProjectBinding = await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const perspective = m.FocusedPerspectiveStore.current();
    const snapshot = (window as any).__museUiV4.virtualStore.boundSnapshot()?.snapshot;
    const directory = snapshot?.directories.find(
      (item: any) => item.dir_id === perspective?.virtualFolderId
    );
    return {
      virtualFolderId: perspective?.virtualFolderId,
      directoryProjectId: directory?.project_id || null,
      selectedMessageId: m.MessageStore.items()[0]?.id || null,
    };
  });
  expect(multiProjectBinding.virtualFolderId).toBe('fixture-v4-moti-project');
  expect(multiProjectBinding.directoryProjectId).toBe('fixture-v4-project-moti');

  const wideBusinessToggle = mainWindow.getByRole('button', { name: '显示或隐藏 Muse 业务信息' });
  if ((await wideBusinessToggle.getAttribute('aria-pressed')) !== 'true') {
    await wideBusinessToggle.click();
  }
  const wideBusinessPanel = mainWindow.locator('.muse-context-panel');
  await expect(wideBusinessPanel).toBeVisible();
  await expect(wideBusinessPanel).toContainText('当前状态');
  await expect(wideBusinessPanel).toContainText('当前项目状态');
  await expect(wideBusinessPanel).toContainText('样品准备');
  await expect(wideBusinessPanel).toContainText('确认样品数量');
  await mainWindow.screenshot({
    path: path.join(visualDir, '07-muse-current-status-1536x816.png'),
    scale: 'css',
  });
  await wideBusinessPanel.getByRole('tab', { name: '项目' }).click();
  await expect(wideBusinessPanel.getByRole('tab', { name: '项目' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(wideBusinessPanel).toContainText('Moti 7.5 inch 样品');
  const multiProjectOptions = await readingBusinessStrip
    .getByRole('combobox', { name: '选择邮件关联项目' })
    .locator('option')
    .allTextContents();
  expect(multiProjectOptions).toEqual(
    expect.arrayContaining(['Moti 7.5 inch 样品', 'Brendan 合成项目'])
  );
  await mainWindow.screenshot({
    path: path.join(visualDir, '08-muse-project-tab-1536x816.png'),
    scale: 'css',
  });
  await mainWindow.screenshot({
    path: path.join(visualDir, '14-multi-project-message-1536x816.png'),
    scale: 'css',
  });
  await wideBusinessPanel.getByRole('button', { name: '关闭 Muse 业务信息' }).click();
  await mainWindow.screenshot({
    path: path.join(visualDir, '09-business-sidebar-closed-1536x816.png'),
    scale: 'css',
  });

  await selectRealFolder('Inbox');
  await installRows('nativeRows');
  const unmatchedRowId = await mainWindow.evaluate(() => {
    const row = (window as any).__museUiV4.rowSets.nativeRows.find((item: any) =>
      item.__messages?.some((message: any) => message.id === 'fixture-v4-message-24')
    );
    if (!row) return null;
    (window as any).__museUiV4.installRows([row]);
    return row.id;
  });
  expect(unmatchedRowId).toBeTruthy();
  await expect(mainWindow.locator(`#list-item-${unmatchedRowId}`)).toBeVisible();
  await mainWindow.locator(`#list-item-${unmatchedRowId}`).click();
  const unmatchedIdentity = await assertReaderSelection();
  expect(unmatchedIdentity.itemIds).toContain('fixture-v4-message-24');
  await expect(mainWindow.locator('#message-list .muse-reading-business')).toHaveCount(0);
  if ((await wideBusinessToggle.getAttribute('aria-pressed')) !== 'true') {
    await wideBusinessToggle.click();
  }
  await expect(wideBusinessPanel).toContainText('尚未精确关联项目');
  await mainWindow.screenshot({
    path: path.join(visualDir, '13-unmatched-message-1536x816.png'),
    scale: 'css',
  });
  await wideBusinessPanel.getByRole('button', { name: '关闭 Muse 业务信息' }).click();

  await selectVirtualFolder('Moti 7.5 inch 样品', 'fixture-v4-moti-project', 4);
  const noMessageSummaryRowId = await mainWindow.evaluate(() => {
    const row = (window as any).__museUiV4.rowSets.motiRows.find((item: any) =>
      item.__messages?.some((message: any) => message.id === 'fixture-v4-message-3')
    );
    return row?.id || null;
  });
  expect(noMessageSummaryRowId).toBeTruthy();
  await mainWindow.locator(`[id="list-item-${noMessageSummaryRowId}"]`).click();
  const noSummaryIdentity = await assertReaderSelection(true);
  expect(noSummaryIdentity.itemIds).toEqual(['fixture-v4-message-3']);
  await expect(mainWindow.locator('#message-list .muse-reading-business')).toContainText(
    '项目现状'
  );
  await expect(mainWindow.locator('#message-list .muse-reading-business')).not.toContainText(
    '本封摘要'
  );
  if ((await wideBusinessToggle.getAttribute('aria-pressed')) !== 'true') {
    await wideBusinessToggle.click();
  }
  await wideBusinessPanel.getByRole('tab', { name: '当前状态' }).click();
  await expect(wideBusinessPanel).toContainText('暂无逐封摘要');
  await expect(wideBusinessPanel).toContainText('样品准备');
  await expect(wideBusinessPanel).toContainText('确认样品数量');
  await mainWindow.screenshot({
    path: path.join(visualDir, '12-project-only-without-message-summary-1536x816.png'),
    scale: 'css',
  });
  await wideBusinessPanel.getByRole('button', { name: '关闭 Muse 业务信息' }).click();

  await selectVirtualFolder('Micro Consulting', 'fixture-v4-micro-parent', 10);
  await mainWindow.locator('.thread-list .list-item').first().click();
  await assertReaderSelection(true);
  await selectVirtualFolder('Moti 7.5 inch 样品', 'fixture-v4-moti-project', 4);
  const afterRapidSwitchBeforeClick = await mainWindow.evaluate(() => ({
    thread: (window as any).$m.MessageStore.thread(),
    items: (window as any).$m.MessageStore.items(),
  }));
  expect(afterRapidSwitchBeforeClick.thread).toBeNull();
  expect(afterRapidSwitchBeforeClick.items).toEqual([]);
  await mainWindow.locator('.thread-list .list-item').first().click();
  const rapidSwitchIdentity = await assertReaderSelection(true);
  expect(rapidSwitchIdentity.threadFolderId).toBe('fixture-v4-moti-project');
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '05-quick-customer-switch-stable-1536x816.png'),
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
    path: path.join(visualDir, '05b-unread-attachment-filters-1536x816.png'),
    scale: 'css',
  });
  await selectRealFolder('Inbox');
  const allFilter = mainWindow.getByRole('button', { name: '全部', exact: true });
  if ((await allFilter.getAttribute('aria-pressed')) !== 'true') await allFilter.click();
  await expect(allFilter).toHaveAttribute('aria-pressed', 'true');
  await installRows('nativeRows');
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
        (window as any).__museUiV4.rowSets.exactRows.length,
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
    path: path.join(visualDir, '10-business-sidebar-overlay-1280x800.png'),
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
    path: path.join(visualDir, 'support-real-virtual-folder-icons-1280x800.png'),
    scale: 'css',
  });

  await mainWindow.evaluate(() => {
    const store = (window as any).__museUiV4.virtualStore;
    store._snapshot = null;
    store._matches = [];
    store.trigger();
  });
  await installRows('nativeRows');
  await setSyntheticSyncState('ok');
  await mainWindow.screenshot({
    path: path.join(visualDir, '11-native-list-without-muse-data-1280x800.png'),
    scale: 'css',
  });
  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const account = m.AccountStore.accountForId('muse-ui-v4-isolated-account');
    account.syncState = 'ok';
    account.syncError = null;
    m.AccountStore.trigger();
    m.OnlineStatusStore._offlineProcesses = {};
    m.OnlineStatusStore.trigger();
    m.FolderSyncProgressStore._statesByAccount['muse-ui-v4-isolated-account'] = {
      INBOX: { busy: true, scanProgress: 0.2, bodyProgress: 0 },
    };
    m.FolderSyncProgressStore.trigger();
  });
  await expect(mainWindow.locator('.mw-sync-state')).toContainText('邮箱同步中');
  await mainWindow.screenshot({
    path: path.join(visualDir, 'mailbox-sync-in-progress-1280x800.png'),
    scale: 'css',
  });

  await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const account = m.AccountStore.accountForId('muse-ui-v4-isolated-account');
    account.syncState = 'sync_error';
    account.syncError = { error: 'Synthetic sync failure for visual review' };
    m.FolderSyncProgressStore._statesByAccount['muse-ui-v4-isolated-account'] = {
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
    path: path.join(visualDir, '20-mailbox-sync-error-details-1280x800.png'),
    scale: 'css',
  });
  const syncErrorPng = fs.readFileSync(
    path.join(visualDir, '20-mailbox-sync-error-details-1280x800.png')
  );
  const syncErrorCapture = {
    width: syncErrorPng.readUInt32BE(16),
    height: syncErrorPng.readUInt32BE(20),
  };
  expect(syncErrorCapture).toEqual({ width: 1280, height: 800 });
  await mainWindow.getByRole('button', { name: '同步失败' }).click();

  await setSyntheticSyncState('ok');
  await selectRealFolder('Inbox');
  if ((await sideToggle.getAttribute('aria-pressed')) === 'true') await sideToggle.click();
  const longHtmlRowId = await mainWindow.evaluate(() => {
    const row = (window as any).__museUiV4.rowSets.nativeRows.find((item: any) =>
      item.__messages?.some((message: any) => message.id === 'fixture-v4-message-40')
    );
    if (!row) return null;
    (window as any).__museUiV4.installRows([row]);
    return row.id;
  });
  expect(longHtmlRowId).toBeTruthy();
  await expect(mainWindow.locator(`[id="list-item-${longHtmlRowId}"]`)).toBeVisible();
  await mainWindow.locator(`[id="list-item-${longHtmlRowId}"]`).click();
  const longHtmlIdentity = await assertReaderSelection();
  expect(longHtmlIdentity.itemIds).toEqual(['fixture-v4-message-40']);
  const longHtmlBody = mainWindow
    .frameLocator('#message-list .message-iframe-container iframe')
    .locator('body');
  await expect(longHtmlBody).toContainText('LONG-HTML-PART-1');
  await expect(longHtmlBody).toContainText('Fixture Company');
  const quotedTextControl = mainWindow.locator('#message-list .quoted-text-control');
  await expect(quotedTextControl).toBeVisible();
  await quotedTextControl.click();
  await expect(longHtmlBody).toContainText('Quoted layer 2');
  await resizeTo(1536, 816);
  await mainWindow.screenshot({
    path: path.join(visualDir, '15-long-html-signature-and-quoted-thread-1536x816.png'),
    scale: 'css',
  });

  await mainWindow.locator('.thread-list .list-item').first().click();
  await assertReaderSelection();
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
      selectedClassName: selected?.className || null,
      unreadDotVisible: Boolean(unread),
      noHorizontalOverflow:
        document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      rowCount: document.querySelectorAll('.thread-list .list-item').length,
    };
  });
  measurements.selectedBg = selectedVisual?.selectedBg || measurements.selectedBg;
  measurements.selectedBefore = selectedVisual?.selectedBefore || measurements.selectedBefore;
  measurements.selectedClassName = selectedVisual?.className || measurements.selectedClassName;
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

  const setSnapshotSyncStatus = async (kind: string, snapshotAgeMinutes = 5) => {
    await mainWindow.evaluate(
      ({ modulePath, statusKind, snapshotAgeMinutes }) => {
        const store = require(modulePath).default;
        store.matchSummary = () => ({
          exact: 124,
          waitingForEmailSync: 0,
          longUnmatched: 0,
          unmatched: 2,
          candidate: 0,
          ambiguous: 0,
          conflict: 0,
        });
        store._status = {
          kind: statusKind,
          lastAttemptAt: Date.now() - 2000,
          lastSuccessfulPollAt: Date.now() - 5000,
          snapshotUpdatedAt: new Date(Date.now() - snapshotAgeMinutes * 60_000).toISOString(),
          mailAnalysisAt: null,
          mailCoverageStartAt: '2026-12-01T00:00:00.000Z',
          mailCoverageEndAt: '2026-12-30T00:00:00.000Z',
          revision: 2,
          detailCode: null,
          retryAfterMs: null,
        };
        store.trigger();
      },
      { modulePath: snapshotSyncStorePath, statusKind: kind, snapshotAgeMinutes }
    );
  };

  const measureToolbarBoundaries = async () =>
    mainWindow.evaluate(() => {
      const toolbar = document.querySelector('.muse-workbench-toolbar') as HTMLElement;
      const items = Array.from(toolbar.children)
        .filter((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.position !== 'absolute' && style.position !== 'fixed' && rect.width > 0;
        })
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            label:
              element.getAttribute('data-testid') ||
              (element as HTMLElement).className?.toString().split(' ')[0] ||
              element.tagName,
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          };
        });
      const collisions = [] as Array<{ first: string; second: string; area: number }>;
      for (let leftIndex = 0; leftIndex < items.length; leftIndex++) {
        for (let rightIndex = leftIndex + 1; rightIndex < items.length; rightIndex++) {
          const first = items[leftIndex];
          const second = items[rightIndex];
          const width = Math.min(first.right, second.right) - Math.max(first.left, second.left);
          const height = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
          if (width > 0.5 && height > 0.5) {
            collisions.push({ first: first.label, second: second.label, area: width * height });
          }
        }
      }
      return { items, collisions };
    });

  await resizeTo(1536, 816);
  await setSnapshotSyncStatus('normal');
  const syncButton = mainWindow.getByTestId('muse-snapshot-sync-status');
  await expect(syncButton).toContainText('Muse 正常');
  await syncButton.click();
  const syncPanel = mainWindow.getByRole('dialog', { name: 'Muse 快照同步状态' });
  await expect(syncPanel).toContainText('最近成功轮询');
  await expect(syncPanel).toContainText('邮箱连接状态');
  await expect(syncPanel).toContainText('快照拉取状态');
  await expect(syncPanel).toContainText('快照数据新鲜度');
  await expect(syncPanel).toContainText('邮件分析覆盖时间');
  await expect(syncPanel).toContainText('快照生成时间');
  await expect(syncPanel).toContainText('协议未提供');
  await expect(syncPanel).toContainText('本地邮件匹配');
  await expect(syncPanel).toContainText('等待邮件同步');
  await expect(syncPanel).toContainText('长期未匹配');
  await expect(syncPanel).toContainText('候选');
  await expect(syncPanel).toContainText('歧义');
  await expect(syncPanel).toContainText('冲突');
  const wideSyncLayout = await mainWindow.evaluate(() => {
    const toolbar = document.querySelector('.muse-workbench-toolbar') as HTMLElement;
    const panel = document.querySelector('.mw-snapshot-sync-details') as HTMLElement;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      toolbarHeight: toolbar.getBoundingClientRect().height,
      panelBounds: panel.getBoundingClientRect().toJSON(),
      noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  const wideToolbarBoundary = await measureToolbarBoundaries();
  expect(wideToolbarBoundary.collisions).toEqual([]);
  expect(Math.abs(wideSyncLayout.viewport.width - 1536)).toBeLessThanOrEqual(1);
  expect(wideSyncLayout.viewport.height).toBeGreaterThanOrEqual(816);
  expect(wideSyncLayout.noHorizontalOverflow).toBe(true);
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-status-normal-1536x816.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1536, height: 816 },
  });

  await mainWindow.getByRole('button', { name: '关闭快照同步状态' }).click();
  await resizeTo(1280, 800);
  await setSnapshotSyncStatus('normal', 35);
  await expect(mainWindow.getByTestId('snapshot-stale')).toContainText('快照超过 30 分钟');
  const staleToolbarBoundary = await measureToolbarBoundaries();
  expect(staleToolbarBoundary.collisions).toEqual([]);
  await expect(syncButton).toContainText('Muse 正常');
  await syncButton.click();
  await expect(syncPanel).toContainText('已超过 30 分钟');
  await expect(syncPanel).toContainText('快照生成时间已超过 30 分钟；轮询状态单独显示。');
  await expect(syncPanel).toContainText('当前 revision');
  const compactSyncLayout = await mainWindow.evaluate(() => {
    const panel = document.querySelector('.mw-snapshot-sync-details') as HTMLElement;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      panelBounds: panel.getBoundingClientRect().toJSON(),
      noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  expect(Math.abs(compactSyncLayout.viewport.width - 1280)).toBeLessThanOrEqual(1);
  expect(compactSyncLayout.viewport.height).toBeGreaterThanOrEqual(800);
  expect(compactSyncLayout.noHorizontalOverflow).toBe(true);
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-status-stale-normal-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  await mainWindow.getByRole('button', { name: '同步设置' }).click();
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveAttribute('type', 'password');
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveValue('');
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-no-token-prefill-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });

  const syntheticPat = 'ghp_synthetic_round2_never_valid';
  await mainWindow.getByLabel('只读 GitHub PAT').fill(syntheticPat);
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-pat-entered-masked-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  await mainWindow.getByRole('button', { name: '保存设置' }).click();
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveCount(0);
  expect(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8')).not.toContain(syntheticPat);
  await mainWindow.getByRole('button', { name: '同步设置' }).click();
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveValue('');
  await expect(syncPanel).toContainText('已有 PAT 保存在 Windows 安全存储中');
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-pat-after-save-empty-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });

  const diagnosticsPath = path.join(configDir, 'diagnostic-export.jsonl');
  await mainWindow.evaluate((destination) => {
    const remote = require('@electron/remote');
    remote.dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
  }, diagnosticsPath);
  await mainWindow.getByRole('button', { name: '取消' }).click();
  await mainWindow.getByRole('button', { name: '导出诊断日志' }).click();
  await expect.poll(() => fs.existsSync(diagnosticsPath)).toBe(true);
  const exportedDiagnostics = fs.readFileSync(diagnosticsPath, 'utf8');
  expect(exportedDiagnostics).not.toContain(syntheticPat);
  expect(exportedDiagnostics).not.toContain(selfAddress);

  const snapshotFixturePath = path.join(
    appPath,
    'internal_packages',
    'account-sidebar',
    'fixtures',
    'protocol-v1'
  );
  const revisionTwoFixturePath = path.join(configDir, 'synthetic-protocol-revision-2');
  fs.mkdirSync(revisionTwoFixturePath, { recursive: true });
  const protocolFilenames = [
    'manifest.json',
    'directories.json',
    'customers.json',
    'projects.json',
    'mail_links.json',
  ];
  const revisionTwoFiles = Object.fromEntries(
    protocolFilenames.map((filename) => [
      filename,
      fs.readFileSync(path.join(snapshotFixturePath, filename)),
    ])
  ) as Record<string, Buffer>;
  const revisionTwoDirectories = JSON.parse(revisionTwoFiles['directories.json'].toString('utf8'));
  const betaDirectory = revisionTwoDirectories.directories.find(
    (item: any) => item.dir_id === 'dir_cust_beta'
  );
  expect(betaDirectory).toBeTruthy();
  betaDirectory.name = 'Beta Components · revision 2';
  betaDirectory.updated_at = new Date().toISOString();
  revisionTwoFiles['directories.json'] = Buffer.from(
    JSON.stringify(revisionTwoDirectories, null, 2),
    'utf8'
  );
  const revisionTwoManifest = JSON.parse(revisionTwoFiles['manifest.json'].toString('utf8'));
  revisionTwoManifest.revision = 2;
  revisionTwoManifest.updated_at = new Date().toISOString();
  revisionTwoManifest.files['directories.json'] = {
    bytes: revisionTwoFiles['directories.json'].byteLength,
    sha256: crypto.createHash('sha256').update(revisionTwoFiles['directories.json']).digest('hex'),
  };
  revisionTwoFiles['manifest.json'] = Buffer.from(
    JSON.stringify(revisionTwoManifest, null, 2),
    'utf8'
  );
  for (const filename of protocolFilenames) {
    fs.writeFileSync(path.join(revisionTwoFixturePath, filename), revisionTwoFiles[filename]);
  }

  const mountSyntheticSnapshot = async (directoryPath: string, replaceExisting: boolean) =>
    mainWindow.evaluate(
      ({ directoryStorePath, syncStorePath, accountId: testAccountId, directoryPath, replace }) => {
        const fsModule = require('fs');
        const pathModule = require('path');
        const store = require(directoryStorePath).default;
        const syncStore = require(syncStorePath).default;
        store._binding = { mailbox_key: 'demo', account_id: testAccountId };
        const sourceScopeKey = syncStore._sourceScopeKey();
        store.setActiveRemoteSourceScope(sourceScopeKey);
        const files = Object.fromEntries(
          [
            'manifest.json',
            'directories.json',
            'customers.json',
            'projects.json',
            'mail_links.json',
          ].map((filename) => [
            filename,
            fsModule.readFileSync(pathModule.join(directoryPath, filename)),
          ])
        );
        return {
          sourceScopeKey,
          result: store.acceptRemoteSnapshotBuffers(files, {
            sourceScopeKey,
            replaceExisting: replace,
          }),
        };
      },
      {
        directoryStorePath: virtualStorePath,
        syncStorePath: snapshotSyncStorePath,
        accountId,
        directoryPath,
        replaceExisting,
      }
    );

  const syntheticFirstCommit = await mountSyntheticSnapshot(snapshotFixturePath, true);
  expect(syntheticFirstCommit.result).toBe('accept');
  await expect(mainWindow.getByText('Beta Components', { exact: true })).toBeVisible();
  await expandTreeItem('Beta Components');

  await selectRealFolder('Inbox');
  const preservationRowId = await mainWindow.evaluate(() => {
    const row = (window as any).__museUiV4.rowSets.nativeRows.find((item: any) =>
      item.__messages?.some((message: any) => message.id === 'fixture-v4-message-40')
    );
    if (!row) return null;
    (window as any).__museUiV4.installRows([row]);
    return row.id;
  });
  expect(preservationRowId).toBeTruthy();
  await mainWindow.locator(`[id="list-item-${preservationRowId}"]`).click();
  const selectionBeforeSnapshot = await assertReaderSelection();
  expect(selectionBeforeSnapshot.itemIds).toEqual(['fixture-v4-message-40']);
  const preservationBody = mainWindow
    .frameLocator('#message-list .message-iframe-container iframe')
    .locator('body');
  await expect(preservationBody).toContainText('LONG-HTML-PART-1');
  const readerScrollRegion = mainWindow.locator('#message-list .scroll-region-content');
  const readerScrollBefore = await readerScrollRegion.evaluate((scroller: HTMLElement) => {
    const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = Math.min(160, maximum);
    return scroller.scrollTop;
  });
  expect(readerScrollBefore).toBeGreaterThan(0);

  const composerPagePromise = findComposer(electronApp, 15_000);
  await mainWindow.evaluate(() => (window as any).$m.Actions.composeNewBlankDraft());
  const composerPage = await composerPagePromise;
  expect(composerPage).not.toBeNull();
  const composerBody = composerPage!
    .locator('.composer-inner-wrap [contenteditable="true"]')
    .first();
  await expect(composerBody).toBeVisible();
  const syntheticDraftText = 'ROUND2-SNAPSHOT-PRESERVATION-DRAFT';
  await composerBody.click();
  await composerPage!.keyboard.type(syntheticDraftText);
  await expect(composerBody).toContainText(syntheticDraftText);

  await mainWindow.evaluate(() => {
    const fixture = (window as any).__museUiV4;
    const counters = { sidebar: 0, threadList: 0, reader: 0, business: 0, toolbar: 0 };
    const observers: MutationObserver[] = [];
    const targets: Array<[keyof typeof counters, string]> = [
      ['sidebar', '.account-sidebar'],
      ['threadList', '.thread-list'],
      ['reader', '.column-MessageList'],
      ['business', '.column-MessageListSidebar'],
      ['toolbar', '.muse-workbench-toolbar'],
    ];
    for (const [key, selector] of targets) {
      const target = document.querySelector(selector);
      if (!target) continue;
      const observer = new MutationObserver((records) => {
        counters[key] += records.length;
      });
      observer.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      observers.push(observer);
    }
    const threadStore = fixture.threadListStore;
    const originalDataSourceFactory = threadStore._createFilteredDataSource;
    const messageStore = (window as any).$m.MessageStore;
    const originalMessageFetch = messageStore._fetchFromCache;
    const calls = { threadDataSourceRefreshes: 0, messageReloads: 0 };
    threadStore._createFilteredDataSource = function (...args: any[]) {
      calls.threadDataSourceRefreshes += 1;
      return originalDataSourceFactory.apply(this, args);
    };
    messageStore._fetchFromCache = function (...args: any[]) {
      calls.messageReloads += 1;
      return originalMessageFetch.apply(this, args);
    };
    (window as any).__museRound2RenderProbe = {
      counters,
      observers,
      calls,
      restore: () => {
        threadStore._createFilteredDataSource = originalDataSourceFactory;
        messageStore._fetchFromCache = originalMessageFetch;
      },
    };
  });
  const syntheticSecondCommit = await mountSyntheticSnapshot(revisionTwoFixturePath, false);
  expect(syntheticSecondCommit.sourceScopeKey).toBe(syntheticFirstCommit.sourceScopeKey);
  expect(syntheticSecondCommit.result).toBe('accept');
  await expect(mainWindow.getByText('Beta Components · revision 2', { exact: true })).toBeVisible();
  await mainWindow.waitForTimeout(500);
  const preservedState = await mainWindow.evaluate(() => {
    const m = (window as any).$m;
    const probe = (window as any).__museRound2RenderProbe;
    for (const observer of probe.observers as MutationObserver[]) observer.disconnect();
    probe.restore();
    const focused = m.FocusedContentStore.focused('thread');
    const messageThread = m.MessageStore.thread();
    const treeItem = Array.from(
      document.querySelectorAll('.account-sidebar .outline-view [role="treeitem"]')
    ).find((item: any) => item.textContent.includes('Beta Components · revision 2')) as
      | HTMLElement
      | undefined;
    const scrollElement = document.querySelector(
      '#message-list .scroll-region-content'
    ) as HTMLElement | null;
    return {
      focusedId: focused?.id || null,
      focusedMessageId: focused?.virtualMessageId || null,
      threadId: messageThread?.id || null,
      selectedMessageIds: m.MessageStore.items().map((item: any) => item.id),
      readerScrollTop: scrollElement?.scrollTop || 0,
      directoryExpanded: treeItem?.getAttribute('aria-expanded') || null,
      renderMutations: probe.counters,
      refreshCalls: probe.calls,
    };
  });
  expect(preservedState.focusedId).toBe(selectionBeforeSnapshot.focusedId);
  expect(preservedState.threadId).toBe(selectionBeforeSnapshot.threadId);
  expect(preservedState.selectedMessageIds).toEqual(selectionBeforeSnapshot.itemIds);
  expect(preservedState.readerScrollTop).toBe(readerScrollBefore);
  expect(preservedState.directoryExpanded).toBe('true');
  await expect(composerBody).toContainText(syntheticDraftText);
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'snapshot-update-state-preserved-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  await composerPage!.screenshot({
    path: path.join(snapshotSyncVisualDir, 'composer-draft-preserved-during-snapshot-update.png'),
    scale: 'css',
  });

  fs.writeFileSync(
    path.join(snapshotSyncVisualDir, 'snapshot-sync-layout.json'),
    JSON.stringify(
      {
        wideSyncLayout,
        compactSyncLayout,
        wideToolbarBoundary,
        staleToolbarBoundary,
        preservedState,
      },
      null,
      2
    )
  );

  await mainWindow.getByRole('button', { name: '关闭快照同步状态' }).click();
  await electronApp.close();
  electronApp = await electron.launch({
    args: [APP_ROOT, '--enable-logging', '--dev', '--config-dir-path', configDir],
    env: { ...process.env, PLAYWRIGHT: '1', MUSE_WORKBENCH: '1' },
    timeout: 30_000,
  });
  let restartedMainWindow: Page | null = null;
  const restartStart = Date.now();
  while (!restartedMainWindow && Date.now() - restartStart < 20_000) {
    for (const page of electronApp.windows()) {
      try {
        await expect
          .poll(() => page.evaluate(() => Boolean((window as any).$m)), { timeout: 500 })
          .toBe(true);
        if (await page.locator('.muse-workbench-toolbar').count()) {
          restartedMainWindow = page;
          break;
        }
      } catch {
        // Wait for the isolated process to mount its default mailbox window.
      }
    }
    if (!restartedMainWindow) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  expect(restartedMainWindow).not.toBeNull();
  mainWindow = restartedMainWindow!;
  await mainWindow.getByTestId('muse-snapshot-sync-status').click();
  await mainWindow.getByRole('button', { name: '同步设置' }).click();
  const patAfterRestart = mainWindow.getByLabel('只读 GitHub PAT');
  await expect(patAfterRestart).toHaveValue('');
  await expect(patAfterRestart).toBeVisible();
  await patAfterRestart.scrollIntoViewIfNeeded();
  await expect(mainWindow.getByRole('dialog', { name: 'Muse 快照同步状态' })).toContainText(
    '已有 PAT 保存在 Windows 安全存储中'
  );
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-pat-after-restart-empty-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
});

test('round 2 snapshot sync status and state preservation', async () => {
  test.setTimeout(240_000);
  const setSnapshotStatus = async (ageMinutes: number) =>
    mainWindow.evaluate(
      ({ storePath, age }) => {
        const store = require(storePath).default;
        store._status = {
          kind: 'normal',
          lastAttemptAt: Date.now() - 2000,
          lastSuccessfulPollAt: Date.now() - 5000,
          snapshotUpdatedAt: new Date(Date.now() - age * 60_000).toISOString(),
          mailAnalysisAt: null,
          mailCoverageStartAt: '2026-12-01T00:00:00.000Z',
          mailCoverageEndAt: '2026-12-30T00:00:00.000Z',
          revision: 1,
          detailCode: null,
          retryAfterMs: null,
        };
        store.trigger();
      },
      { storePath: snapshotSyncStorePath, age: ageMinutes }
    );

  const measureToolbar = () =>
    mainWindow.evaluate(() => {
      const toolbar = document.querySelector('.muse-workbench-toolbar') as HTMLElement;
      const boxes = Array.from(toolbar.children)
        .map((element) => ({ element, rect: element.getBoundingClientRect() }))
        .filter(({ element, rect }) => {
          const style = getComputedStyle(element);
          return style.position !== 'absolute' && style.position !== 'fixed' && rect.width > 0;
        });
      const intersections = [] as Array<{ first: string; second: string }>;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i].rect;
          const b = boxes[j].rect;
          if (
            Math.min(a.right, b.right) > Math.max(a.left, b.left) + 0.5 &&
            Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 0.5
          ) {
            intersections.push({
              first: boxes[i].element.className.toString().split(' ')[0],
              second: boxes[j].element.className.toString().split(' ')[0],
            });
          }
        }
      }
      return { intersections, toolbarHeight: toolbar.getBoundingClientRect().height };
    });
  const measureStatusText = () =>
    mainWindow.evaluate(() =>
      ['mailbox-sync-status', 'muse-snapshot-sync-status'].map((testId) => {
        const button = document.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;
        const label = button.querySelector(
          testId === 'mailbox-sync-status' ? '.mw-sync-state-label' : '.mw-snapshot-sync-label'
        ) as HTMLElement;
        const range = document.createRange();
        range.selectNodeContents(label);
        const textRect = range.getBoundingClientRect();
        const labelRect = label.getBoundingClientRect();
        const style = getComputedStyle(button);
        return {
          testId,
          text: label.textContent?.trim() || '',
          buttonWidth: button.getBoundingClientRect().width,
          clientWidth: button.clientWidth,
          scrollWidth: button.scrollWidth,
          labelWidth: labelRect.width,
          textWidth: textRect.width,
          overflow: style.overflow,
          textOverflow: style.textOverflow,
          maxWidth: style.maxWidth,
        };
      })
    );

  await resizeTo(1536, 816);
  await setSnapshotStatus(5);
  const statusButton = mainWindow.getByTestId('muse-snapshot-sync-status');
  await expect(statusButton).toContainText('Muse 正常');
  await statusButton.click();
  const statusPanel = mainWindow.getByRole('dialog', { name: 'Muse 快照同步状态' });
  for (const label of [
    '邮箱连接状态',
    '快照拉取状态',
    '快照数据新鲜度',
    '最近成功轮询',
    '快照生成时间',
    '邮件分析覆盖时间',
    '邮件分析时间',
  ]) {
    await expect(statusPanel).toContainText(label);
  }
  const wideBoundary = await measureToolbar();
  const wideStatusText = await measureStatusText();
  expect(wideBoundary.intersections).toEqual([]);
  expect(wideBoundary.toolbarHeight).toBeLessThanOrEqual(50);
  for (const status of wideStatusText) {
    expect(status.buttonWidth).toBeGreaterThan(32);
    expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth + 1);
    expect(status.labelWidth + 1).toBeGreaterThanOrEqual(status.textWidth);
    expect(status.textOverflow).not.toBe('ellipsis');
  }
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-status-normal-1536x816.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1536, height: 816 },
  });

  await mainWindow.getByRole('button', { name: '关闭快照同步状态' }).click();
  await resizeTo(1280, 800);
  await setSnapshotStatus(35);
  await expect(mainWindow.getByTestId('snapshot-stale')).toContainText('快照超过 30 分钟');
  await expect(statusButton).toContainText('Muse 正常');
  const compactBoundary = await measureToolbar();
  const compactStatusText = await measureStatusText();
  expect(compactBoundary.intersections).toEqual([]);
  for (const status of compactStatusText) {
    expect(status.buttonWidth).toBeGreaterThan(32);
    expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth + 1);
    expect(status.labelWidth + 1).toBeGreaterThanOrEqual(status.textWidth);
    expect(status.textOverflow).not.toBe('ellipsis');
  }
  await statusButton.click();
  await expect(statusPanel).toContainText('快照生成时间已超过 30 分钟；轮询状态单独显示。');
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-status-stale-normal-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  // Keep this visual test independent from the Windows credential vault. The credential contract
  // is covered by the sync unit tests; the UI test uses a disposable in-memory secure-store stub.
  await mainWindow.evaluate((syncStorePath) => {
    let savedToken: string | null = null;
    const store = require(syncStorePath).default;
    store._tokenStore = {
      available: async () => true,
      read: async () => savedToken,
      write: async (token: string) => {
        savedToken = token;
      },
      clear: async () => {
        savedToken = null;
      },
    };
    (window as any).__museSyntheticCredentialState = { read: () => savedToken };
  }, snapshotSyncStorePath);
  await mainWindow.getByRole('button', { name: '同步设置' }).click();
  const patInput = mainWindow.getByLabel('只读 GitHub PAT');
  await expect(patInput).toHaveAttribute('type', 'password');
  await expect(patInput).toBeVisible();
  await expect(patInput).toHaveValue('');
  await patInput.scrollIntoViewIfNeeded();
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-no-token-prefill-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  const syntheticPat = 'ghp_synthetic_round2_never_valid';
  await patInput.fill(syntheticPat);
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-pat-entered-masked-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  await mainWindow.getByRole('button', { name: '保存设置' }).click();
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveCount(0);
  expect(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8')).not.toContain(syntheticPat);
  await mainWindow.getByRole('button', { name: '同步设置' }).click();
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveValue('');
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toBeVisible();
  await mainWindow.getByLabel('只读 GitHub PAT').scrollIntoViewIfNeeded();
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-pat-after-save-empty-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  console.log('[round2-ui] PAT save/reopen confirmed; input blank and visible.');
  await statusButton.click({ timeout: 5_000 });
  console.log('[round2-ui] status panel closed.');

  const fixturePath = path.join(appPath, 'internal_packages/account-sidebar/fixtures/protocol-v1');
  const revisionTwoPath = path.join(configDir, 'synthetic-protocol-revision-2');
  fs.mkdirSync(revisionTwoPath, { recursive: true });
  const filenames = [
    'manifest.json',
    'directories.json',
    'customers.json',
    'projects.json',
    'mail_links.json',
  ];
  const files = Object.fromEntries(
    filenames.map((filename) => [filename, fs.readFileSync(path.join(fixturePath, filename))])
  ) as Record<string, Buffer>;
  const mount = async (directoryPath: string, replaceExisting: boolean) =>
    mainWindow.evaluate(
      ({ directoryStorePath, syncStorePath, localAccountId, directoryPath, replace }) => {
        const fsModule = require('fs');
        const pathModule = require('path');
        const directoryStore = require(directoryStorePath).default;
        const syncStore = require(syncStorePath).default;
        const m = (window as any).$m;
        const categories = (window as any).__museUiV4.rowSets.categories;
        m.CategoryStore._categoryCache[localAccountId] = Object.fromEntries(
          categories.map((item: any) => [item.id, item])
        );
        m.CategoryStore._standardCategories[localAccountId] = categories.filter((item: any) =>
          ['inbox', 'sent'].includes(item.role)
        );
        m.CategoryStore._userCategories[localAccountId] = categories.filter(
          (item: any) => item.role === 'user'
        );
        m.CategoryStore.trigger();
        fsModule.mkdirSync(directoryStore._museDirectory, { recursive: true });
        fsModule.writeFileSync(
          pathModule.join(directoryStore._museDirectory, 'protocol-v1-binding.json'),
          JSON.stringify({ mailbox_key: 'demo', account_id: localAccountId })
        );
        directoryStore._binding = { mailbox_key: 'demo', account_id: localAccountId };
        const sourceScopeKey = syncStore._sourceScopeKey();
        directoryStore.setActiveRemoteSourceScope(sourceScopeKey);
        const buffers = Object.fromEntries(
          [
            'manifest.json',
            'directories.json',
            'customers.json',
            'projects.json',
            'mail_links.json',
          ].map((filename) => [
            filename,
            fsModule.readFileSync(pathModule.join(directoryPath, filename)),
          ])
        );
        return directoryStore.acceptRemoteSnapshotBuffers(buffers, {
          sourceScopeKey,
          replaceExisting: replace,
        });
      },
      {
        directoryStorePath: virtualStorePath,
        syncStorePath: snapshotSyncStorePath,
        localAccountId: accountId,
        directoryPath,
        replace: replaceExisting,
      }
    );
  expect(await mount(fixturePath, true)).toBe('accept');
  console.log('[round2-ui] synthetic snapshot mounted.');
  await expandTreeItem('Inbox');
  await expect(mainWindow.getByText('Beta Components', { exact: true })).toBeVisible();
  await expandTreeItem('Beta Components');
  const expandedBetaKey = `muse-virtual-${accountId}-dir_cust_beta`;
  const expandedBeforeUpdate = await mainWindow.evaluate(
    (key) => (window as any).AppEnv.savedState.sidebarKeysCollapsed[key] === false,
    expandedBetaKey
  );
  expect(expandedBeforeUpdate).toBe(true);
  await selectRealFolder('Inbox');
  const rowId = await mainWindow.evaluate(() => {
    const row = (window as any).__museUiV4.rowSets.nativeRows.find((item: any) =>
      item.__messages?.some((message: any) => message.id === 'fixture-v4-message-40')
    );
    if (!row) return null;
    (window as any).__museUiV4.installRows([row]);
    return row.id;
  });
  expect(rowId).toBeTruthy();
  await mainWindow.locator(`[id="list-item-${rowId}"]`).click();
  const selectedBefore = await assertReaderSelection();
  const readerBody = mainWindow
    .frameLocator('#message-list .message-iframe-container iframe')
    .locator('body');
  await expect(readerBody).toContainText('LONG-HTML-PART-1');
  const scrollRegion = mainWindow.locator('#message-list .scroll-region-content');
  const scrollBefore = await scrollRegion.evaluate((element: HTMLElement) => {
    element.scrollTop = Math.min(160, element.scrollHeight - element.clientHeight);
    return element.scrollTop;
  });
  expect(scrollBefore).toBeGreaterThan(0);
  const composerPromise = findComposer(electronApp, 15_000);
  await mainWindow.evaluate(() => (window as any).$m.Actions.composeNewBlankDraft());
  const composer = await composerPromise;
  expect(composer).not.toBeNull();
  const composerBody = composer!.locator('.composer-inner-wrap [contenteditable="true"]').first();
  const draftText = 'ROUND2-SNAPSHOT-PRESERVATION-DRAFT';
  await composerBody.click();
  await composer!.keyboard.type(draftText);
  const syntheticDialogCountBeforeSnapshotUpdate = await mainWindow.evaluate(
    () => (window as any).__museUiDialogErrors.length
  );

  await mainWindow.evaluate(() => {
    const fixture = (window as any).__museUiV4;
    const counts = { sidebar: 0, threadList: 0, reader: 0, business: 0, toolbar: 0 };
    const observers: MutationObserver[] = [];
    for (const [key, selector] of [
      ['sidebar', '.account-sidebar'],
      ['threadList', '.thread-list'],
      ['reader', '.column-MessageList'],
      ['business', '.column-MessageListSidebar'],
      ['toolbar', '.muse-workbench-toolbar'],
    ] as Array<[keyof typeof counts, string]>) {
      const target = document.querySelector(selector);
      if (!target) continue;
      const observer = new MutationObserver((records) => (counts[key] += records.length));
      observer.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      observers.push(observer);
    }
    const threadStore = fixture.threadListStore;
    const originalRefresh = threadStore._createFilteredDataSource;
    const messageStore = (window as any).$m.MessageStore;
    const originalFetch = messageStore._fetchFromCache;
    const calls = { datasourceRefreshes: 0, messageReloads: 0 };
    threadStore._createFilteredDataSource = function (...args: any[]) {
      calls.datasourceRefreshes += 1;
      return originalRefresh.apply(this, args);
    };
    messageStore._fetchFromCache = function (...args: any[]) {
      calls.messageReloads += 1;
      return originalFetch.apply(this, args);
    };
    (window as any).__museRound2Probe = {
      counts,
      observers,
      calls,
      restore: () => {
        threadStore._createFilteredDataSource = originalRefresh;
        messageStore._fetchFromCache = originalFetch;
      },
    };
  });
  const nextDirectories = JSON.parse(files['directories.json'].toString('utf8'));
  const beta = nextDirectories.directories.find(
    (directory: any) => directory.dir_id === 'dir_cust_beta'
  );
  beta.name = 'Beta Components · revision 2';
  const directoriesBytes = Buffer.from(JSON.stringify(nextDirectories, null, 2));
  files['directories.json'] = directoriesBytes;
  const manifest = JSON.parse(files['manifest.json'].toString('utf8'));
  manifest.revision = 2;
  manifest.updated_at = new Date().toISOString();
  manifest.files['directories.json'] = {
    bytes: directoriesBytes.byteLength,
    sha256: crypto.createHash('sha256').update(directoriesBytes).digest('hex'),
  };
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2));
  for (const filename of filenames)
    fs.writeFileSync(path.join(revisionTwoPath, filename), files[filename]);
  expect(await mount(revisionTwoPath, false)).toBe('accept');
  await expect(mainWindow.getByText('Beta Components · revision 2', { exact: true })).toBeVisible();
  await mainWindow.waitForTimeout(500);
  const after = await mainWindow.evaluate((expandedKey) => {
    const m = (window as any).$m;
    const currentProbe = (window as any).__museRound2Probe;
    for (const observer of currentProbe.observers as MutationObserver[]) observer.disconnect();
    currentProbe.restore();
    const selected = m.MessageStore.items().map((item: any) => item.id);
    const scroll = document.querySelector('#message-list .scroll-region-content') as HTMLElement;
    const betaItem = Array.from(
      document.querySelectorAll('.account-sidebar [role="treeitem"]')
    ).find((item: any) => item.textContent.includes('Beta Components · revision 2')) as
      | HTMLElement
      | undefined;
    const fixture = (window as any).__museUiV4;
    const summarizeItems = (items: any[]): any[] =>
      items.map((item) => ({
        id: item.id,
        name: item.name,
        collapsed: item.collapsed,
        children: summarizeItems(item.children || []),
      }));
    const sidebarTree = [
      fixture.sidebarStore.standardSection(),
      ...fixture.sidebarStore.userSections(),
    ]
      .filter(Boolean)
      .map((section: any) => ({ title: section.title, items: summarizeItems(section.items) }));
    const folders = m.CategoryStore.categories(fixture.inboxPerspective.accountIds[0]).map(
      (folder: any) => ({
        id: folder.id,
        path: folder.path,
        role: folder.role,
        accountId: folder.accountId,
      })
    );
    return {
      selected,
      focusedId: m.FocusedContentStore.focused('thread')?.id || null,
      scrollTop: scroll?.scrollTop || 0,
      expanded: (window as any).AppEnv.savedState.sidebarKeysCollapsed[expandedKey] === false,
      visibleBeta: Boolean(betaItem),
      virtualDomNames: Array.from(
        document.querySelectorAll('.account-sidebar .muse-virtual-folder')
      ).map((item: any) => item.textContent.trim()),
      sidebarTree,
      virtualRootIds: fixture.virtualStore.data().virtualRoots.map((root: any) => root.id),
      snapshotDiagnostics: {
        boundRevision: fixture.virtualStore.protocolSnapshotRevision(),
        snapshotRevision: fixture.virtualStore._snapshot?.manifest?.revision ?? null,
        binding: fixture.virtualStore.bindingIdentity(),
        snapshotScope: fixture.virtualStore.sourceScopeKey(),
        activeScope: fixture.virtualStore.activeRemoteSourceScopeKey(),
        pendingMountIds: fixture.virtualStore.pendingMountIds(),
        folders,
      },
      renderMutations: currentProbe.counts,
      refreshCalls: currentProbe.calls,
    };
  }, expandedBetaKey);
  expect(after.selected).toEqual(selectedBefore.itemIds);
  expect(after.focusedId).toBe(selectedBefore.focusedId);
  expect(after.scrollTop).toBe(scrollBefore);
  expect(after.expanded).toBe(true);
  expect(after.renderMutations).toBeTruthy();
  const syntheticDialogCountAfterSnapshotUpdate = await mainWindow.evaluate(
    () => (window as any).__museUiDialogErrors.length
  );
  expect(syntheticDialogCountAfterSnapshotUpdate).toBe(syntheticDialogCountBeforeSnapshotUpdate);
  await expect(composerBody).toContainText(draftText);
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'snapshot-update-state-preserved-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  await composer!.screenshot({
    path: path.join(snapshotSyncVisualDir, 'composer-draft-preserved-during-snapshot-update.png'),
    scale: 'css',
  });
  await composer!.close();
  await mainWindow.bringToFront();
  console.log(
    '[round2-ui] synthetic revision update preserved reader, selection, folder and draft.'
  );

  const timedPollFixturePath = path.join(configDir, 'synthetic-protocol-timed-revision-3');
  fs.mkdirSync(timedPollFixturePath, { recursive: true });
  const timedFiles = { ...files };
  const timedDirectories = JSON.parse(timedFiles['directories.json'].toString('utf8'));
  timedDirectories.directories.push({
    created_at: '2026-12-30T10:00:00Z',
    customer_id: 'cust_beta',
    dir_id: 'dir_timed_poll',
    kind: 'category',
    name: '定时轮询目录',
    order: 99,
    parent_id: 'dir_cust_beta',
    project_id: null,
    updated_at: '2026-12-30T10:00:00Z',
  });
  const timedLinks = JSON.parse(timedFiles['mail_links.json'].toString('utf8'));
  timedLinks.mail_links.push({
    date_utc: '2026-12-30T10:00:00Z',
    deadline: null,
    derived_from: null,
    dir_ids: ['dir_timed_poll'],
    direction: 'in',
    mail_key: 'mk_timed_poll',
    primary_dir_id: 'dir_timed_poll',
    seen_via: ['forward'],
    summary: 'Synthetic timed-poll exact-match fixture',
    thread_key: 'tk_timed_poll',
    todo: null,
    urgent: false,
    message_id_hash: crypto
      .createHash('sha256')
      .update('fixture-v4-40@muse-workbench.test', 'utf8')
      .digest('hex'),
    from_hash: null,
    subject_hash: null,
    date_estimated: true,
    project_ids: [],
    customer_ids: ['cust_beta'],
  });
  timedFiles['directories.json'] = Buffer.from(JSON.stringify(timedDirectories, null, 2));
  timedFiles['mail_links.json'] = Buffer.from(JSON.stringify(timedLinks, null, 2));
  const timedManifest = JSON.parse(timedFiles['manifest.json'].toString('utf8'));
  timedManifest.revision = 3;
  timedManifest.updated_at = new Date().toISOString();
  timedManifest.counts.directories = timedDirectories.directories.length;
  timedManifest.counts.mails = timedLinks.mail_links.length;
  for (const filename of filenames.slice(1)) {
    timedManifest.files[filename] = {
      bytes: timedFiles[filename].byteLength,
      sha256: crypto.createHash('sha256').update(timedFiles[filename]).digest('hex'),
    };
  }
  timedFiles['manifest.json'] = Buffer.from(JSON.stringify(timedManifest, null, 2));
  for (const filename of filenames)
    fs.writeFileSync(path.join(timedPollFixturePath, filename), timedFiles[filename]);

  await expandTreeItem('Beta Components · revision 2');
  const timerHarness = await mainWindow.evaluate(
    ({ syncStorePath, coordinatorPath, directoryStorePath, baselinePath, nextPath }) => {
      const fsModule = require('fs');
      const pathModule = require('path');
      const syncStore = require(syncStorePath).default;
      const directoryStore = require(directoryStorePath).default;
      const { MuseSnapshotSyncCoordinator } = require(coordinatorPath);
      const filenames = [
        'manifest.json',
        'directories.json',
        'customers.json',
        'projects.json',
        'mail_links.json',
      ];
      const readFiles = (directory: string) =>
        Object.fromEntries(
          filenames.map((filename) => [
            filename,
            fsModule.readFileSync(pathModule.join(directory, filename)),
          ])
        );
      const baselineFiles = readFiles(baselinePath);
      const nextFiles = readFiles(nextPath);
      const events: any[] = [];
      syncStore.stop();
      const runtimeSettings = {
        ...syncStore.settings(),
        enabled: true,
        owner: 'synthetic-owner',
        repository: 'timed-poll-fixture',
        branch: 'main',
        workStart: '00:00',
        workEnd: '23:59',
        workDays: [0, 1, 2, 3, 4, 5, 6],
        workIntervalSeconds: 1,
        offHoursIntervalSeconds: 1,
      };
      syncStore._settings = runtimeSettings;
      const sourceScopeKey = syncStore._sourceScopeKey();
      directoryStore.setActiveRemoteSourceScope(sourceScopeKey);
      directoryStore.acceptRemoteSnapshotBuffers(baselineFiles, {
        sourceScopeKey,
        replaceExisting: true,
      });
      const bound = directoryStore.boundSnapshot();
      if (!bound || bound.snapshot.manifest.revision !== 2)
        throw new Error('Timed-poll E2E could not establish synthetic revision 2.');

      let phase = 0;
      let pollCount = 0;
      let publishedAt = 0;
      const api = {
        getHead: async () => {
          pollCount += 1;
          const sha = phase === 0 ? 'a'.repeat(40) : 'b'.repeat(40);
          events.push({ type: 'branch-sha', poll: pollCount, at: Date.now(), sha });
          await new Promise((resolve) => setTimeout(resolve, 12));
          return sha;
        },
        getContent: async (
          _settings: any,
          sha: string,
          filename: string,
          _token: string,
          etag: string | null
        ) => {
          events.push({ type: 'request', poll: pollCount, filename, sha, etag, at: Date.now() });
          await new Promise((resolve) => setTimeout(resolve, 12));
          if (phase === 0 && filename === 'manifest.json' && etag === '"timed-r2"') {
            events.push({ type: 'manifest-304', poll: pollCount, at: Date.now() });
            return { status: 304 as const, etag: '"timed-r2"' };
          }
          const files = phase === 0 ? baselineFiles : nextFiles;
          events.push({
            type: filename === 'manifest.json' ? 'manifest-200' : 'payload-200',
            poll: pollCount,
            filename,
            at: Date.now(),
          });
          return {
            status: 200 as const,
            etag: filename === 'manifest.json' ? '"timed-r3"' : null,
            bytes: files[filename],
          };
        },
      };
      let persisted: any = {
        scopeKey: sourceScopeKey,
        revisionScopeKey: syncStore._revisionScopeKey(),
        acceptedRevision: 2,
        acceptedEtag: '"timed-r2"',
        acceptedCommitSha: 'a'.repeat(40),
        acceptedSnapshotDigest: bound.snapshot.snapshotDigest,
        lastAttemptAt: Date.now(),
        lastSuccessfulPollAt: Date.now(),
        lastKind: 'normal',
        lastDetailCode: null,
      };
      const state = {
        load: () => ({ ...persisted }),
        save: (next: any) => {
          persisted = { ...next };
          events.push({ type: 'state-save', revision: next.acceptedRevision, at: Date.now() });
        },
        appendLog: (event: any) => events.push({ type: 'log', code: event.code, at: Date.now() }),
      };
      const coordinator = new MuseSnapshotSyncCoordinator({
        api,
        cache: {
          current: () => directoryStore.boundSnapshot()?.snapshot || null,
          sourceScopeKey: () => directoryStore.sourceScopeKey(),
          accept: (buffers: any, options: any) => {
            const result = directoryStore.acceptRemoteSnapshotBuffers(buffers, options);
            events.push({
              type: 'snapshot-accepted',
              result,
              revision: directoryStore.protocolSnapshotRevision(),
              at: Date.now(),
            });
            return result;
          },
        },
        state,
        token: {
          read: async () => 'synthetic-token-only',
          write: async () => undefined,
          clear: async () => undefined,
          available: async () => true,
        },
        settings: () => syncStore._settings,
        scopeKey: () => syncStore._sourceScopeKey(),
        revisionScopeKey: () => syncStore._revisionScopeKey(),
        onStatus: (status: any) => {
          syncStore._status = status;
          syncStore.trigger();
        },
      });
      syncStore._coordinator = coordinator;
      syncStore._status = coordinator.status();
      syncStore._started = false;
      syncStore._timer = null;
      syncStore._run = null;
      (window as any).__timedPoll = {
        events,
        api,
        phase: () => phase,
        setPublished: () => {
          phase = 1;
          publishedAt = Date.now();
          return publishedAt;
        },
        publishedAt: () => publishedAt,
        directoryStore,
        stop: () => {
          syncStore.stop();
        },
      };
      syncStore.start();
      return { sourceScopeKey, revision: bound.snapshot.manifest.revision };
    },
    {
      syncStorePath: snapshotSyncStorePath,
      coordinatorPath: snapshotSyncCoordinatorPath,
      directoryStorePath: virtualStorePath,
      baselinePath: revisionTwoPath,
      nextPath: timedPollFixturePath,
    }
  );
  expect(timerHarness.revision).toBe(2);
  await expect
    .poll(
      () =>
        mainWindow.evaluate(() =>
          (window as any).__timedPoll.events.some((event: any) => event.type === 'manifest-304')
        ),
      { timeout: 10_000 }
    )
    .toBe(true);
  const timedPollPublishedAt = await mainWindow.evaluate(() =>
    (window as any).__timedPoll.setPublished()
  );
  let timedPollResult: any = null;
  try {
    await expect
      .poll(
        () =>
          mainWindow.evaluate(() => {
            const timed = (window as any).__timedPoll;
            const visible = Array.from(
              document.querySelectorAll('.account-sidebar .muse-virtual-folder')
            ).some((item: any) => item.textContent.includes('定时轮询目录'));
            return visible && timed.directoryStore.protocolSnapshotRevision() === 3;
          }),
        { timeout: 15_000, intervals: [100, 250, 500] }
      )
      .toBe(true);
    timedPollResult = await mainWindow.evaluate(() => {
      const timed = (window as any).__timedPoll;
      const match = timed.directoryStore
        .matchRecords()
        .find((item: any) => item.mail_key === 'mk_timed_poll');
      const visible = Array.from(
        document.querySelectorAll('.account-sidebar .muse-virtual-folder')
      ).some((item: any) => item.textContent.includes('定时轮询目录'));
      if (!timed.events.some((event: any) => event.type === 'directory-visible')) {
        timed.events.push({ type: 'directory-visible', at: Date.now() });
      }
      const secondPoll = timed.events.find(
        (event: any) => event.type === 'branch-sha' && event.poll === 2
      );
      return {
        visible,
        matchStatus: match?.status,
        localMessageId: match?.local_message_id,
        revision: timed.directoryStore.protocolSnapshotRevision(),
        waitToSecondPollMs: secondPoll ? secondPoll.at - timed.publishedAt() : null,
        endToEndMs: Date.now() - timed.publishedAt(),
        events: timed.events,
      };
    });
  } catch (error) {
    const debug = await mainWindow.evaluate(() => {
      const timed = (window as any).__timedPoll;
      return {
        events: timed?.events || [],
        revision: timed?.directoryStore.protocolSnapshotRevision() ?? null,
        sidebarNames: Array.from(
          document.querySelectorAll('.account-sidebar .muse-virtual-folder')
        ).map((item: any) => item.textContent.trim()),
      };
    });
    console.log(`[round3-timed-poll-debug] ${JSON.stringify(debug)}`);
    throw error;
  }
  expect(timedPollResult.visible).toBe(true);
  expect(timedPollResult.revision).toBe(3);
  expect(timedPollResult.waitToSecondPollMs).toBeGreaterThanOrEqual(800);
  expect(timedPollResult.waitToSecondPollMs).toBeLessThan(5000);
  const timedEvents = timedPollResult.events as Array<{
    type: string;
    revision?: number;
    exact?: number;
  }>;
  const acceptedAt = timedEvents.findIndex(
    (event) => event.type === 'snapshot-accepted' && event.revision === 3
  );
  const visibleAt = timedEvents.findIndex((event) => event.type === 'directory-visible');
  expect(acceptedAt).toBeGreaterThan(-1);
  expect(visibleAt).toBeGreaterThan(acceptedAt);
  await expect(mainWindow.getByText('定时轮询目录', { exact: true })).toBeVisible();
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'timed-poll-new-directory-visible-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  await mainWindow.evaluate(() => (window as any).__timedPoll.stop());
  console.log(
    `[round3-ui] timer poll -> download -> validate -> rendered directory: ${timedPollResult.endToEndMs}ms, scheduled wait ${timedPollResult.waitToSecondPollMs}ms.`
  );

  fs.writeFileSync(
    path.join(snapshotSyncVisualDir, 'snapshot-sync-layout.json'),
    JSON.stringify(
      {
        wideBoundary,
        compactBoundary,
        wideStatusText,
        compactStatusText,
        timedPoll: {
          publishedAt: timedPollPublishedAt,
          endToEndMs: timedPollResult.endToEndMs,
          waitToSecondPollMs: timedPollResult.waitToSecondPollMs,
          events: timedPollResult.events,
        },
        renderProbe: after,
        syntheticDialogCountBeforeSnapshotUpdate,
        syntheticDialogCountAfterSnapshotUpdate,
      },
      null,
      2
    )
  );
  await electronApp.close();
  electronApp = await electron.launch({
    args: [APP_ROOT, '--enable-logging', '--dev', '--config-dir-path', configDir],
    env: { ...process.env, PLAYWRIGHT: '1', MUSE_WORKBENCH: '1' },
    timeout: 30_000,
  });
  const restartStart = Date.now();
  let restarted: Page | null = null;
  while (!restarted && Date.now() - restartStart < 45_000) {
    for (const page of electronApp.windows()) {
      try {
        if (await page.locator('.muse-workbench-toolbar').count()) {
          restarted = page;
          break;
        }
      } catch {
        // Electron is remounting its isolated default window.
      }
    }
    if (!restarted) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  expect(restarted).not.toBeNull();
  mainWindow = restarted!;
  await resizeTo(1280, 800);
  await mainWindow.evaluate((syncStorePath) => {
    // Simulate a token persisted in the OS credential store. The value remains test-only and is
    // returned only to hasSavedToken(); the form must still open with an empty input.
    const store = require(syncStorePath).default;
    store._tokenStore = {
      available: async () => true,
      read: async () => 'ghp_synthetic_round2_never_valid',
      write: async () => undefined,
      clear: async () => undefined,
    };
  }, snapshotSyncStorePath);
  await mainWindow.getByTestId('muse-snapshot-sync-status').click();
  await mainWindow.getByRole('button', { name: '同步设置' }).click();
  const patAfterRestart = mainWindow.getByLabel('只读 GitHub PAT');
  await expect(patAfterRestart).toHaveValue('');
  await expect(patAfterRestart).toBeVisible();
  await patAfterRestart.scrollIntoViewIfNeeded();
  await expect(patAfterRestart).toBeInViewport();
  await expect(mainWindow.getByRole('dialog', { name: 'Muse 快照同步状态' })).toContainText(
    '已有 PAT 保存在 Windows 安全存储中'
  );
  await mainWindow.screenshot({
    path: path.join(snapshotSyncVisualDir, 'sync-settings-pat-after-restart-empty-1280x800.png'),
    scale: 'css',
    clip: { x: 0, y: 0, width: 1280, height: 800 },
  });
  console.log('[round2-ui] after restart, PAT input remains blank.');
});
