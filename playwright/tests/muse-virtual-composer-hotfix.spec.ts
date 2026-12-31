import { test, expect, ElectronApplication, Page } from '@playwright/test';
import { _electron as electron } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { APP_ROOT, findComposer } from '../helpers';

const accountId = 'muse-hotfix-fixture-account';
const selfAddress = 'muse-test-user@example.test';
const componentPath = path.resolve(
  __dirname,
  '../../app/internal_packages/message-list/lib/message-controls.tsx'
);
const visualDir = path.resolve(
  __dirname,
  '../../artifacts/MuseWorkbench-ui-v4-reader-win32-x64/visual-acceptance'
);
test.setTimeout(90_000);

let electronApp: ElectronApplication;
let mainWindow: Page;
let configDir: string;
let fixtureNumber = 0;

async function startIsolatedApp() {
  fixtureNumber = 0;
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-workbench-compose-hotfix-'));
  const account = {
    id: accountId,
    metadata: [],
    name: 'Isolated Muse Workbench Test Account',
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
    label: selfAddress,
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
            workspace: { mode: 'split' },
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
    page.on('pageerror', (error) => console.error('[muse test renderer]', error.stack || error));
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('[muse test console]', message.text());
    });
  };
  electronApp.on('window', recordWindowErrors);
  electronApp.windows().forEach(recordWindowErrors);
  try {
    const start = Date.now();
    while (!mainWindow && Date.now() - start < 20_000) {
      for (const page of electronApp.windows()) {
        let windowType = '';
        try {
          const settings = new URL(page.url()).searchParams.get('loadSettings');
          windowType = settings ? JSON.parse(decodeURIComponent(settings)).windowType : '';
        } catch {
          continue;
        }
        if (windowType !== 'default') continue;
        try {
          // The synthetic profile has no synced mail. Wait for the production package exports;
          // the reply control is mounted directly against the production component.
          await expect
            .poll(() => page.evaluate(() => Boolean((window as any).$m)), {
              timeout: 1_000,
            })
            .toBe(true);
          mainWindow = page;
          break;
        } catch {
          // The default window has not finished mounting yet.
        }
      }
      if (!mainWindow) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!mainWindow)
      throw new Error('The isolated default mailbox window did not finish mounting.');
  } catch (error) {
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
    console.error('[muse test windows]', JSON.stringify(windows));
    await electronApp.close().catch(() => undefined);
    if (configDir && fs.existsSync(configDir))
      fs.rmSync(configDir, { recursive: true, force: true });
    throw error;
  }
}

async function stopIsolatedApp() {
  if (electronApp) {
    for (const page of electronApp.windows()) {
      await page.close({ runBeforeUnload: false }).catch(() => undefined);
    }
    await electronApp.close().catch(() => undefined);
  }
  electronApp = null as any;
  mainWindow = null as any;
  if (configDir && fs.existsSync(configDir)) fs.rmSync(configDir, { recursive: true, force: true });
  configDir = '';
}

async function withIsolatedApp(work: () => Promise<void>) {
  await startIsolatedApp();
  try {
    await work();
  } finally {
    await stopIsolatedApp();
  }
}

async function mountVirtualMessageControl() {
  fixtureNumber += 1;
  const suffix = String(fixtureNumber);
  return mainWindow.evaluate(
    ({
      accountId: testAccountId,
      selfAddress: me,
      componentPath: sourcePath,
      suffix: idSuffix,
    }) => {
      const {
        Contact,
        DatabaseStore,
        FocusedPerspectiveStore,
        MailboxPerspective,
        Message,
        MessageStore,
        Thread,
      } = (window as any).$m;
      const React = require('react');
      const ReactDOM = require('react-dom');
      const Controls = require(sourcePath).default;
      const threadId = `muse-hotfix-real-thread-${idSuffix}`;
      const sourceHeaderId = `<muse-hotfix-source-${idSuffix}@example.test>`;
      const thread = new Thread({
        id: threadId,
        accountId: testAccountId,
        subject: 'Fixture thread',
      });
      const message = new Message({
        id: `muse-hotfix-source-message-${idSuffix}`,
        headerMessageId: sourceHeaderId,
        threadId,
        accountId: testAccountId,
        from: [
          new Contact({
            accountId: testAccountId,
            name: 'Fixture Sender',
            email: 'sender@example.test',
          }),
        ],
        to: [
          new Contact({ accountId: testAccountId, email: me }),
          new Contact({ accountId: testAccountId, email: 'colleague@example.test' }),
        ],
        cc: [new Contact({ accountId: testAccountId, email: 'copy@example.test' })],
        bcc: [new Contact({ accountId: testAccountId, email: 'private-copy@example.test' })],
        replyTo: [],
        body: `EXACT-SOURCE-${idSuffix}`,
        plaintext: true,
        subject: `Exact source ${idSuffix}`,
        date: new Date('2026-01-01T00:00:00Z'),
        files: [],
        draft: false,
      });
      const sibling = new Message({
        id: `muse-hotfix-sibling-message-${idSuffix}`,
        headerMessageId: `<muse-hotfix-sibling-${idSuffix}@example.test>`,
        threadId,
        accountId: testAccountId,
        from: [new Contact({ accountId: testAccountId, email: 'other-project@example.test' })],
        to: [new Contact({ accountId: testAccountId, email: me })],
        replyTo: [],
        body: `SIBLING-MUST-STAY-OUT-${idSuffix}`,
        plaintext: true,
        subject: `Sibling source ${idSuffix}`,
        date: new Date('2026-01-02T00:00:00Z'),
        files: [],
        draft: false,
      });
      const row: any = new Thread({
        id: `muse-virtual-message:fixture:${message.id}`,
        accountId: testAccountId,
        subject: message.subject,
      });
      row.virtualMessageId = message.id;
      row.virtualThreadId = threadId;
      row.virtualFolderId = 'muse-hotfix-virtual-folder';
      row.__messages = [message];

      const perspective = MailboxPerspective.forMuseVirtualDirectory(
        testAccountId,
        'fake-inbox-folder',
        row.virtualFolderId,
        'Fake virtual folder',
        [message.id]
      );
      FocusedPerspectiveStore._current = perspective;
      MessageStore._thread = row;
      MessageStore._items = [sibling, message];
      MessageStore._itemsLoading = false;
      MessageStore.trigger();

      const originalDatabaseFind = DatabaseStore.find;
      DatabaseStore.find = function (model: any, id: string, ...args: any[]) {
        if (model === Thread && id === threadId) return Promise.resolve(thread);
        return originalDatabaseFind.call(this, model, id, ...args);
      };

      const host = document.createElement('div');
      host.id = 'muse-compose-hotfix-controls';
      host.style.cssText = 'position:fixed;left:12px;top:12px;z-index:999999;background:white';
      document.body.appendChild(host);
      const control = ReactDOM.render(
        React.createElement(Controls, { thread: row, message }),
        host
      );
      (window as any).__museComposeHotfix = {
        host,
        thread,
        message,
        sibling,
        control,
        sourceHeaderId,
        originalDatabaseFind,
      };
      return {
        sourceHeaderId,
        sourceMarker: `EXACT-SOURCE-${idSuffix}`,
        threadId,
        messageId: message.id,
      };
    },
    { accountId, selfAddress, componentPath, suffix }
  );
}

test('virtual reply opens a visible focused native composer for the exact Message', async () => {
  await withIsolatedApp(async () => {
    fs.mkdirSync(visualDir, { recursive: true });
    const fixture = await mountVirtualMessageControl();
    await mainWindow.locator('#muse-compose-hotfix-controls .primary-item').click();

    const composerPage = await findComposer(electronApp, 15_000);
    expect(composerPage).not.toBeNull();
    const composer = composerPage!.locator('.composer-inner-wrap').last();
    await expect(composer).toBeVisible();
    const body = composer.locator('[contenteditable="true"]').first();
    await expect(body).toBeVisible();
    await composerPage!.screenshot({
      path: path.join(visualDir, '16-virtual-reply-independent-composer.png'),
    });
    await expect
      .poll(() =>
        body.evaluate((el) => el === document.activeElement || el.contains(document.activeElement))
      )
      .toBe(true);

    const draftState = await mainWindow.evaluate((headerId) => {
      const store = (window as any).$m.DraftStore;
      const draft = Object.values(store._draftSessions)
        .map((session: any) => session.draft())
        .find((item: any) => item?.replyToHeaderMessageId === headerId) as any;
      const virtualItems = (window as any).$m.MessageStore.items();
      return {
        threadId: draft?.threadId,
        replyToHeaderMessageId: draft?.replyToHeaderMessageId,
        body: draft?.body || '',
        virtualMessageIds: virtualItems.map((item: any) => item.id),
      };
    }, fixture.sourceHeaderId);
    expect(draftState.threadId).toBe(fixture.threadId);
    expect(draftState.replyToHeaderMessageId).toBe(fixture.sourceHeaderId);
    expect(draftState.body).toContain(fixture.sourceMarker);
    expect(draftState.body).not.toContain('SIBLING-MUST-STAY-OUT');
    expect(draftState.body).not.toContain('Muse');
    expect(draftState.virtualMessageIds).not.toContain('muse-hotfix-sibling-message-1');

    await body.click();
    await composerPage!.keyboard.type('P0-TEST-ONLY-TEXT');
    await expect(body).toContainText('P0-TEST-ONLY-TEXT');
  });
});

test('virtual Reply All opens an independent composer for the exact Message', async () => {
  await withIsolatedApp(async () => {
    fs.mkdirSync(visualDir, { recursive: true });
    const fixture = await mountVirtualMessageControl();
    await mainWindow.evaluate(() => {
      const control = (window as any).__museComposeHotfix.control;
      const replyAll = control
        ._items()
        .find((item: any) => item.image === 'ic-dropdown-replyall.png');
      if (!replyAll) throw new Error('Reply All was not available for the synthetic message.');
      replyAll.select();
    });

    const composerPage = await findComposer(electronApp, 15_000);
    expect(composerPage).not.toBeNull();
    const composer = composerPage!.locator('.composer-inner-wrap').last();
    const body = composer.locator('[contenteditable="true"]').first();
    await expect(composer).toBeVisible();
    await expect(body).toBeVisible();
    await composerPage!.screenshot({
      path: path.join(visualDir, '17-virtual-reply-all-independent-composer.png'),
    });

    const draftState = await mainWindow.evaluate((headerId) => {
      const store = (window as any).$m.DraftStore;
      const draft = Object.values(store._draftSessions)
        .map((session: any) => session.draft())
        .find((item: any) => item?.replyToHeaderMessageId === headerId) as any;
      const emails = (items: any[]) => (items || []).map((item) => item.email);
      return {
        threadId: draft?.threadId,
        to: emails(draft?.to),
        cc: emails(draft?.cc),
        body: draft?.body || '',
      };
    }, fixture.sourceHeaderId);
    expect(draftState.threadId).toBe(fixture.threadId);
    expect(draftState.to).toContain('sender@example.test');
    expect(draftState.cc).toEqual(
      expect.arrayContaining(['colleague@example.test', 'copy@example.test'])
    );
    expect(draftState.to.concat(draftState.cc)).not.toContain('private-copy@example.test');
    expect(draftState.body).toContain(fixture.sourceMarker);
    expect(draftState.body).not.toContain('SIBLING-MUST-STAY-OUT');
  });
});

test('virtual Forward opens an independent composer for the exact Message', async () => {
  await withIsolatedApp(async () => {
    fs.mkdirSync(visualDir, { recursive: true });
    const fixture = await mountVirtualMessageControl();
    await mainWindow.evaluate(() => {
      const control = (window as any).__museComposeHotfix.control;
      const forward = control
        ._items()
        .find((item: any) => item.image === 'ic-dropdown-forward.png');
      if (!forward) throw new Error('Forward was not available for the synthetic message.');
      forward.select();
    });

    const composerPage = await findComposer(electronApp, 15_000);
    expect(composerPage).not.toBeNull();
    const composer = composerPage!.locator('.composer-inner-wrap').last();
    const body = composer.locator('[contenteditable="true"]').first();
    await expect(composer).toBeVisible();
    await expect(body).toBeVisible();
    await composerPage!.screenshot({
      path: path.join(visualDir, '18-virtual-forward-independent-composer.png'),
    });

    const draftState = await mainWindow.evaluate((headerId) => {
      const store = (window as any).$m.DraftStore;
      const draft = Object.values(store._draftSessions)
        .map((session: any) => session.draft())
        .find((item: any) => item?.forwardedHeaderMessageId === headerId) as any;
      return {
        threadId: draft?.threadId,
        body: draft?.body || '',
        to: (draft?.to || []).map((item: any) => item.email),
      };
    }, fixture.sourceHeaderId);
    expect(draftState.threadId).toBe(fixture.threadId);
    expect(draftState.to).toEqual([]);
    expect(draftState.body).toContain(fixture.sourceMarker);
    expect(draftState.body).not.toContain('SIBLING-MUST-STAY-OUT');
  });
});
