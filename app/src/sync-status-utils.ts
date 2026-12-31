export type MuseSyncStatusKind =
  | 'unconfigured'
  | 'normal'
  | 'syncing'
  | 'complete'
  | 'offline'
  | 'failed'
  | 'partial-error'
  | 'partial-offline'
  | 'retrying';

export interface SyncStatusAccount {
  id: string;
  syncState?: string;
}

export function deriveMuseSyncStatus(
  accounts: SyncStatusAccount[],
  offlineAccountIds: ReadonlySet<string>,
  folderStateByAccount: Record<
    string,
    Record<string, { busy?: boolean; scanProgress?: number; bodyProgress?: number }>
  >,
  retryingAccountIds: ReadonlySet<string> = new Set()
): { kind: MuseSyncStatusKind; accountIds: string[]; failedAccountIds: string[] } {
  if (accounts.length === 0) return { kind: 'unconfigured', accountIds: [], failedAccountIds: [] };
  const failed = accounts.filter((account) => account.syncState && account.syncState !== 'ok');
  const failedIds = failed.map((account) => account.id);
  if (failedIds.some((id) => retryingAccountIds.has(id))) {
    return {
      kind: 'retrying',
      accountIds: accounts.map((account) => account.id),
      failedAccountIds: failedIds,
    };
  }
  if (failed.length > 0) {
    return {
      kind: failed.length === accounts.length ? 'failed' : 'partial-error',
      accountIds: accounts.map((account) => account.id),
      failedAccountIds: failedIds,
    };
  }

  const offline = accounts.filter((account) => offlineAccountIds.has(account.id));
  if (offline.length > 0) {
    return {
      kind: offline.length === accounts.length ? 'offline' : 'partial-offline',
      accountIds: accounts.map((account) => account.id),
      failedAccountIds: offline.map((account) => account.id),
    };
  }

  const folderStates = accounts.flatMap((account) =>
    Object.values(folderStateByAccount[account.id] || {})
  );
  if (folderStates.some((folder) => folder.busy)) {
    return {
      kind: 'syncing',
      accountIds: accounts.map((account) => account.id),
      failedAccountIds: [],
    };
  }
  if (
    folderStates.length > 0 &&
    folderStates.every((folder) => folder.scanProgress >= 1 && folder.bodyProgress >= 1)
  ) {
    return {
      kind: 'complete',
      accountIds: accounts.map((account) => account.id),
      failedAccountIds: [],
    };
  }
  return {
    kind: 'normal',
    accountIds: accounts.map((account) => account.id),
    failedAccountIds: [],
  };
}
