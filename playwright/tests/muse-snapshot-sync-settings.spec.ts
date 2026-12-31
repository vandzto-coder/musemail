import { test, expect, ElectronApplication, Page } from '@playwright/test';
import { _electron as electron } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { APP_ROOT } from '../helpers';

const fakeToken = 'ghp_synthetic_settings_regression_only';

let electronApp: ElectronApplication | null = null;
let mainWindow: Page | null = null;
let configDir = '';

async function launchIsolatedApp() {
  const packagedExecutable = process.env.MUSE_WORKBENCH_TEST_EXECUTABLE_PATH;
  electronApp = await electron.launch({
    ...(packagedExecutable
      ? { executablePath: packagedExecutable, args: ['--config-dir-path', configDir] }
      : { args: [APP_ROOT, '--enable-logging', '--dev', '--config-dir-path', configDir] }),
    env: {
      ...process.env,
      PLAYWRIGHT: '1',
      MUSE_WORKBENCH: '1',
      MUSE_WORKBENCH_TEST_DISABLE_MAILSYNC: '1',
      MUSE_WORKBENCH_TEST_DISABLE_SNAPSHOT_AUTOPOLL: '1',
    },
    timeout: 30_000,
  });

  const recordWindow = (page: Page) => {
    page.on('dialog', (dialog) => void dialog.dismiss());
    page.on('pageerror', (error) => console.error('[snapshot settings test]', error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('[snapshot settings renderer]', message.text());
    });
  };
  electronApp.on('window', recordWindow);
  electronApp.windows().forEach(recordWindow);

  const startedAt = Date.now();
  while (!mainWindow && Date.now() - startedAt < 30_000) {
    for (const page of electronApp.windows()) {
      if (
        await page
          .locator('.muse-workbench-toolbar')
          .count()
          .catch(() => 0)
      ) {
        mainWindow = page;
        break;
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
    throw new Error(
      `Isolated Muse Workbench window did not finish mounting: ${JSON.stringify(windows)}`
    );
  }
  await expect(mainWindow.locator('.muse-workbench-toolbar')).toBeVisible();
}

async function openSettings() {
  if (!mainWindow) throw new Error('Test window is unavailable.');
  const status = mainWindow.getByTestId('muse-snapshot-sync-status');
  if ((await status.getAttribute('aria-expanded')) !== 'true') await status.click();
  await mainWindow.getByRole('button', { name: '同步设置' }).click();
  await expect(mainWindow.getByLabel('启用自动快照轮询')).toBeVisible();
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-snapshot-settings-regression-'));
  const account = {
    id: 'sync-settings-synthetic-account',
    metadata: [],
    name: 'Synthetic Settings Test Account',
    provider: 'imap',
    emailAddress: 'sync-settings@example.test',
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
    label: 'Synthetic Settings Test Account',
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
  await launchIsolatedApp();
});

test.afterAll(async () => {
  await electronApp?.close().catch(() => undefined);
  electronApp = null;
  mainWindow = null;
  const resolvedTempRoot = path.resolve(os.tmpdir());
  const resolvedConfigDir = path.resolve(configDir);
  const relative = path.relative(resolvedTempRoot, resolvedConfigDir);
  if (relative && !relative.startsWith(`..${path.sep}`) && relative !== '..') {
    fs.rmSync(resolvedConfigDir, { recursive: true, force: true });
  }
});

test('allows manual check with automatic polling disabled and preserves the settings draft across refresh and restart', async () => {
  test.setTimeout(120_000);
  if (!mainWindow) throw new Error('Test window is unavailable.');

  // The explicit test guard prevents all scheduled GitHub calls. PAT writes below use only a
  // synthetic token and the normal Windows safeStorage implementation in a disposable profile.
  await openSettings();
  const enabled = mainWindow.getByLabel('启用自动快照轮询');
  await expect(enabled).not.toBeChecked();
  await mainWindow.getByLabel('仓库所有者').fill('synthetic-owner');
  await mainWindow.getByLabel('私有仓库').fill('synthetic-repository');
  await mainWindow.getByLabel('分支').fill('snapshot');

  // Persist a configured source with automatic polling disabled and no credential. The manual
  // action should run its one-shot path, then report the missing token instead of silently
  // returning the unconfigured status.
  await mainWindow.getByRole('button', { name: '保存设置' }).click();
  await expect(mainWindow.getByLabel('启用自动快照轮询')).toHaveCount(0);
  await mainWindow.getByTestId('muse-snapshot-manual-check').click();
  await expect(mainWindow.locator('.mw-snapshot-sync-summary')).toHaveText('Muse 需要认证');

  await openSettings();
  const configuredEnabled = mainWindow.getByLabel('启用自动快照轮询');
  await expect(configuredEnabled).not.toBeChecked();
  await configuredEnabled.check();

  // Trigger a real coordinator status update while the enabled checkbox is only a local draft.
  // The stored setting is still disabled and the missing token makes the expected result quick.
  await mainWindow.getByTestId('muse-snapshot-manual-check').click();
  await expect(mainWindow.locator('.mw-snapshot-sync-summary')).toHaveText('Muse 需要认证');
  await expect(configuredEnabled).toBeChecked();

  await mainWindow.getByLabel('只读 GitHub PAT').fill(fakeToken);
  await mainWindow.getByRole('button', { name: '保存设置' }).click();
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveCount(0);

  const persisted = JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'))['*'][
    'muse-workbench'
  ]['snapshot-sync'].settings;
  expect(persisted).toMatchObject({
    enabled: true,
    owner: 'synthetic-owner',
    repository: 'synthetic-repository',
    branch: 'snapshot',
  });
  expect(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8')).not.toContain(fakeToken);

  await openSettings();
  const reopenedEnabled = mainWindow.getByLabel('启用自动快照轮询');
  await expect(reopenedEnabled).toBeChecked();
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveValue('');
  await expect(mainWindow.getByRole('dialog', { name: 'Muse 快照同步状态' })).toContainText(
    '已有 PAT 保存在 Windows 安全存储中'
  );
  await mainWindow.getByRole('button', { name: '取消' }).click();

  await electronApp?.close();
  electronApp = null;
  mainWindow = null;
  await launchIsolatedApp();
  if (!mainWindow) throw new Error('Restarted test window is unavailable.');
  await openSettings();
  await expect(mainWindow.getByLabel('启用自动快照轮询')).toBeChecked();
  await expect(mainWindow.getByLabel('仓库所有者')).toHaveValue('synthetic-owner');
  await expect(mainWindow.getByLabel('私有仓库')).toHaveValue('synthetic-repository');
  await expect(mainWindow.getByLabel('分支')).toHaveValue('snapshot');
  await expect(mainWindow.getByLabel('只读 GitHub PAT')).toHaveValue('');
  await expect(mainWindow.getByRole('dialog', { name: 'Muse 快照同步状态' })).toContainText(
    '已有 PAT 保存在 Windows 安全存储中'
  );

  console.log(
    '[snapshot-settings] checked state survived store trigger, save, reopen, and Electron restart; PAT remained saved but blank in the password field.'
  );
});
