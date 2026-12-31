import { IpcMain } from 'electron';
import { handleFromMailspringWindows } from './trusted-ipc';
import {
  registerSnapshotGitHubFetchHandler,
  SnapshotFetchConfig,
} from './muse-snapshot-github-fetch-core';

export {
  decryptStoredCredentialText,
  encryptCredentialMapUpdate,
  storedCredentialBuffer,
} from './muse-snapshot-github-fetch-core';

/** Production adapter: the shared handler is reachable only from trusted Mailspring windows. */
export function registerMuseSnapshotGitHubFetchIPC(ipcMain: IpcMain, config: SnapshotFetchConfig) {
  registerSnapshotGitHubFetchHandler(ipcMain, config, (main, channel, handler) => {
    handleFromMailspringWindows(main, channel, handler as any);
  });
}
