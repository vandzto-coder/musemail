import React from 'react';
import {
  Actions,
  Account,
  AccountStore,
  FocusedPerspectiveStore,
  FolderSyncProgressStore,
  OnlineStatusStore,
  WorkspaceStore,
} from 'mailspring-exports';
import { deriveMuseSyncStatus, MuseSyncStatusKind } from '../../../src/sync-status-utils';
import MuseSnapshotSyncPanel from './muse-snapshot-sync-panel';
import { InjectedComponentSet } from '../../../src/components/injected-component-set';

interface ToolbarState {
  query: string;
  syncStatus: { kind: MuseSyncStatusKind; accountIds: string[]; failedAccountIds: string[] };
  businessOpen: boolean;
  syncDetailsOpen: boolean;
}

const iconPaths: Record<string, React.ReactNode> = {
  compose: (
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
    </>
  ),
  tree: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16M13 8h5M13 12h5M13 16h5" />
    </>
  ),
  back: (
    <>
      <path d="m14 5-7 7 7 7" />
      <path d="M7 12h13" />
    </>
  ),
  forward: (
    <>
      <path d="m10 5 7 7-7 7" />
      <path d="M17 12H4" />
    </>
  ),
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.8" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 7v5h-5" />
      <path d="M4.9 9a7 7 0 0 1 12-2l3.1 5M4 17v-5h5" />
      <path d="M19.1 15a7 7 0 0 1-12 2L4 12" />
    </>
  ),
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>
  ),
};

function Icon({ name }: { name: keyof typeof iconPaths }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {iconPaths[name]}
    </svg>
  );
}

export default class MuseWorkbenchToolbar extends React.Component<
  Record<string, unknown>,
  ToolbarState
> {
  static displayName = 'MuseWorkbenchToolbar';

  private queryInput = React.createRef<HTMLInputElement>();
  private unlisteners: Array<() => void> = [];
  private history: any[] = [];
  private future: any[] = [];
  private lastPerspective: any = FocusedPerspectiveStore.current();
  private navigationTarget: any = null;
  private lastWidth = window.innerWidth;
  private responsiveBusinessHidden = false;
  private responsiveTreeHidden = false;
  private retryingAccountIds = new Set<string>();
  private retryTimer: NodeJS.Timeout | null = null;
  private commandDisposable: { dispose: () => void } | null = null;

  constructor(props) {
    super(props);
    const hidden = WorkspaceStore.hiddenLocations().some(
      (location) => location.id === WorkspaceStore.Location.MessageListSidebar.id
    );
    this.state = {
      query: (FocusedPerspectiveStore.current() as any).searchQuery || '',
      syncStatus: this._deriveSyncStatus(),
      businessOpen: window.innerWidth >= 1500 && !hidden,
      syncDetailsOpen: false,
    };
  }

  componentDidMount() {
    AppEnv.getCurrentWindow().setSheetOffset(48);
    this.unlisteners.push(
      FocusedPerspectiveStore.listen(() => this._onPerspectiveChange()),
      AccountStore.listen(() => this._refreshSyncStatus()),
      OnlineStatusStore.listen(() => this._refreshSyncStatus()),
      FolderSyncProgressStore.listen(() => this._refreshSyncStatus())
    );
    this._applyResponsiveWorkspaceVisibility();
    this._applyResponsiveClasses();
    window.addEventListener('resize', this._onResize);
    document.addEventListener('keydown', this._onKeyDown, true);
    this.commandDisposable = AppEnv.commands.add(document.body, {
      'muse-workbench:show-business': this._showBusiness,
      'muse-workbench:hide-business': this._hideBusiness,
    });
  }

  componentWillUnmount() {
    this.unlisteners.forEach((unlisten) => unlisten());
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('keydown', this._onKeyDown, true);
    this.commandDisposable?.dispose();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    document.body.classList.remove('muse-wb-tree-open', 'muse-wb-business-open');
  }

  private _onPerspectiveChange() {
    const next = FocusedPerspectiveStore.current();
    const previous = this.lastPerspective;
    if (previous && next && !previous.isEqual(next)) {
      if (this.navigationTarget && this.navigationTarget.isEqual(next)) {
        this.navigationTarget = null;
      } else {
        this.history.push(previous);
        this.history = this.history.slice(-40);
        this.future = [];
      }
      this.lastPerspective = next;
    }
    this.setState({
      query: (next as any).searchQuery || '',
      syncStatus: this._deriveSyncStatus(),
    });
  }

  private _deriveSyncStatus() {
    const perspective = FocusedPerspectiveStore.current();
    const accountIds = perspective.accountIds?.length
      ? perspective.accountIds
      : AccountStore.accountIds();
    const accounts = accountIds
      .map((id) => AccountStore.accountForId(id))
      .filter(Boolean)
      .map((account) => ({ id: account.id, syncState: account.syncState }));
    const offlineIds = new Set(accountIds.filter((id) => !OnlineStatusStore.isAccountOnline(id)));
    return deriveMuseSyncStatus(
      accounts,
      offlineIds,
      FolderSyncProgressStore.getSyncState(),
      this.retryingAccountIds
    );
  }

  private _refreshSyncStatus = () => {
    const syncStatus = this._deriveSyncStatus();
    this.setState((previous) => ({
      syncStatus,
      syncDetailsOpen: syncStatus.failedAccountIds.length > 0 && previous.syncDetailsOpen,
    }));
  };

  private _syncStatusLabel() {
    const { kind, failedAccountIds } = this.state.syncStatus;
    if (kind === 'unconfigured') return '未连接邮箱';
    if (kind === 'syncing') return '邮箱同步中';
    if (kind === 'complete') return '同步完成';
    if (kind === 'offline') return '离线';
    if (kind === 'partial-offline') return '部分账户离线';
    if (kind === 'partial-error') return '部分账户异常';
    if (kind === 'retrying') return '正在重试';
    if (kind === 'failed') {
      const failed = failedAccountIds.map((id) => AccountStore.accountForId(id)).filter(Boolean);
      return failed.some((account) => account.syncState === Account.SYNC_STATE_AUTH_FAILED)
        ? '需要重新认证'
        : '同步失败';
    }
    return '同步正常';
  }

  private _syncStatusDetails() {
    const status = this.state.syncStatus;
    if (status.failedAccountIds.length === 0) return this._syncStatusLabel();
    return status.failedAccountIds
      .map((id) => {
        const account = AccountStore.accountForId(id);
        const detail = account?.syncError?.error;
        return [account?.label || account?.name || id, detail].filter(Boolean).join('：');
      })
      .join('\n');
  }

  private _handleSyncStatusClick = () => {
    const failed = this.state.syncStatus.failedAccountIds
      .map((id) => AccountStore.accountForId(id))
      .filter(Boolean);
    if (failed.length > 0) {
      this.setState((previous) => ({ syncDetailsOpen: !previous.syncDetailsOpen }));
      return;
    }
    if (
      this.state.syncStatus.kind === 'offline' ||
      this.state.syncStatus.kind === 'partial-offline'
    ) {
      AppEnv.mailsyncBridge.sendSyncMailNow();
    }
  };

  private _retryFailedAccounts = () => {
    const failed = this.state.syncStatus.failedAccountIds
      .map((id) => AccountStore.accountForId(id))
      .filter(Boolean);
    if (failed.length === 0) return;
    failed.forEach((account) => this.retryingAccountIds.add(account.id));
    this.setState({ syncDetailsOpen: false });
    this._refreshSyncStatus();
    failed.forEach((account) => AppEnv.mailsyncBridge.forceRelaunchClient(account));
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryingAccountIds.clear();
      this.retryTimer = null;
      this._refreshSyncStatus();
    }, 10000);
  };

  private _reconnectFailedAccount = () => {
    const account = this.state.syncStatus.failedAccountIds
      .map((id) => AccountStore.accountForId(id))
      .find((item) => item?.syncState === Account.SYNC_STATE_AUTH_FAILED);
    if (!account) return;
    this.setState({ syncDetailsOpen: false });
    Actions.switchPreferencesTab('Account', { accountId: account.id });
    Actions.openPreferences();
  };

  private _onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (
      event.key === 'Escape' &&
      window.innerWidth < 1500 &&
      this.state.businessOpen &&
      !target?.closest('.composer, [contenteditable="true"]')
    ) {
      event.preventDefault();
      event.stopPropagation();
      this._hideBusiness();
      return;
    }
    if (event.key === 'Escape' && this.state.syncDetailsOpen) {
      event.preventDefault();
      this.setState({ syncDetailsOpen: false });
      return;
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      event.stopPropagation();
      this.queryInput.current?.focus();
      this.queryInput.current?.select();
    }
  };

  private _onResize = () => {
    const width = window.innerWidth;
    if (width < 1200) {
      const treeHidden = WorkspaceStore.hiddenLocations().some(
        (location) => location.id === WorkspaceStore.Location.RootSidebar.id
      );
      if (!treeHidden) {
        Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.RootSidebar);
        this.responsiveTreeHidden = true;
      }
      document.body.classList.remove('muse-wb-tree-open');
    } else if (this.lastWidth < 1200 && this.responsiveTreeHidden) {
      Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.RootSidebar);
      this.responsiveTreeHidden = false;
      document.body.classList.remove('muse-wb-tree-open');
    }
    if (this.lastWidth >= 1500 && width < 1500) {
      const hidden = WorkspaceStore.hiddenLocations().some(
        (location) => location.id === WorkspaceStore.Location.MessageListSidebar.id
      );
      if (!hidden) {
        Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.MessageListSidebar);
        this.responsiveBusinessHidden = true;
      }
      this.setState({ businessOpen: false });
      document.body.classList.remove('muse-wb-business-open');
    } else if (this.lastWidth < 1500 && width >= 1500) {
      const hidden = WorkspaceStore.hiddenLocations().some(
        (location) => location.id === WorkspaceStore.Location.MessageListSidebar.id
      );
      if (this.responsiveBusinessHidden && hidden) {
        Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.MessageListSidebar);
        this.responsiveBusinessHidden = false;
        this.setState({ businessOpen: true });
      } else if (hidden && !this._businessHiddenByUser()) {
        Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.MessageListSidebar);
        this.setState({ businessOpen: true });
      } else {
        this.setState({ businessOpen: !hidden });
      }
    }
    this.lastWidth = width;
    this._applyResponsiveClasses();
  };

  private _applyResponsiveClasses() {
    if (window.innerWidth >= 1200) document.body.classList.remove('muse-wb-tree-open');
    if (this.state.businessOpen) document.body.classList.add('muse-wb-business-open');
    else document.body.classList.remove('muse-wb-business-open');
  }

  private _applyResponsiveWorkspaceVisibility() {
    if (window.innerWidth < 1200) {
      const hidden = WorkspaceStore.hiddenLocations().some(
        (location) => location.id === WorkspaceStore.Location.RootSidebar.id
      );
      if (!hidden) {
        Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.RootSidebar);
        this.responsiveTreeHidden = true;
      }
    }
    if (window.innerWidth < 1500) {
      const hidden = WorkspaceStore.hiddenLocations().some(
        (location) => location.id === WorkspaceStore.Location.MessageListSidebar.id
      );
      if (!hidden) {
        Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.MessageListSidebar);
        this.responsiveBusinessHidden = true;
      }
    } else {
      const hidden = WorkspaceStore.hiddenLocations().some(
        (location) => location.id === WorkspaceStore.Location.MessageListSidebar.id
      );
      if (hidden && !this._businessHiddenByUser()) {
        Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.MessageListSidebar);
        this.setState({ businessOpen: true });
      }
    }
  }

  private _businessHiddenByUser() {
    const configured = AppEnv.config.get('core.workspace.hiddenLocations') || {};
    return Boolean(configured[WorkspaceStore.Location.MessageListSidebar.id]);
  }

  private _toggleTree = () => {
    if (window.innerWidth < 1200) {
      const hidden = WorkspaceStore.hiddenLocations().some(
        (location) => location.id === WorkspaceStore.Location.RootSidebar.id
      );
      Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.RootSidebar);
      this.responsiveTreeHidden = false;
      document.body.classList.toggle('muse-wb-tree-open', hidden);
      return;
    }
    Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.RootSidebar);
  };

  private _toggleBusiness = () => {
    if (this.state.businessOpen) {
      this._hideBusiness();
    } else {
      this._showBusiness();
    }
  };

  private _showBusiness = () => {
    const hidden = WorkspaceStore.hiddenLocations().some(
      (location) => location.id === WorkspaceStore.Location.MessageListSidebar.id
    );
    if (hidden) Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.MessageListSidebar);
    AppEnv.config.set('core.messageListSidebar.panel', 'muse-context');
    this.responsiveBusinessHidden = false;
    this.setState({ businessOpen: true });
    document.body.classList.add('muse-wb-business-open');
  };

  private _hideBusiness = () => {
    const hidden = WorkspaceStore.hiddenLocations().some(
      (location) => location.id === WorkspaceStore.Location.MessageListSidebar.id
    );
    if (!hidden) Actions.toggleWorkspaceLocationHidden(WorkspaceStore.Location.MessageListSidebar);
    this.responsiveBusinessHidden = false;
    this.setState({ businessOpen: false });
    document.body.classList.remove('muse-wb-business-open');
  };

  private _navigate = (direction: 'back' | 'forward') => {
    const source = direction === 'back' ? this.history : this.future;
    if (source.length === 0) return;
    const target = source.pop();
    const other = direction === 'back' ? this.future : this.history;
    other.push(FocusedPerspectiveStore.current());
    this.navigationTarget = target;
    Actions.focusMailboxPerspective(target);
  };

  private _submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    Actions.searchQuerySubmitted(this.state.query.trim());
  };

  private _openMenu = () => {
    const { applicationMenu } = require('@electron/remote').getGlobal('application');
    applicationMenu.menu.popup({});
  };

  render() {
    const syncLabel = this._syncStatusLabel();
    return (
      <div className="muse-workbench-toolbar" role="toolbar" aria-label="Muse Workbench 工具栏">
        <button
          className="mw-compose-button"
          title="撰写新邮件"
          aria-label="撰写新邮件"
          onClick={() => Actions.composeNewBlankDraft()}
        >
          <Icon name="compose" />
          <span>撰写</span>
        </button>
        <button
          className="mw-tool-button"
          title="显示或隐藏目录"
          aria-label="显示或隐藏目录"
          onClick={this._toggleTree}
        >
          <Icon name="tree" />
        </button>
        <span className="mw-tool-divider" />
        <button
          className="mw-tool-button"
          title="后退"
          aria-label="后退"
          disabled={this.history.length === 0}
          onClick={() => this._navigate('back')}
        >
          <Icon name="back" />
        </button>
        <button
          className="mw-tool-button"
          title="前进"
          aria-label="前进"
          disabled={this.future.length === 0}
          onClick={() => this._navigate('forward')}
        >
          <Icon name="forward" />
        </button>
        <form className="mw-global-search" role="search" onSubmit={this._submitSearch}>
          <Icon name="search" />
          <input
            ref={this.queryInput}
            aria-label="搜索邮件"
            placeholder="搜索邮件"
            value={this.state.query}
            onChange={(event) => {
              this.setState({ query: event.currentTarget.value });
              Actions.searchQueryChanged(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') event.currentTarget.blur();
            }}
          />
          <kbd>Ctrl K</kbd>
        </form>
        <div className="mw-toolbar-spacer" />
        <InjectedComponentSet
          className="mw-fixed-message-actions-slot"
          matching={{ role: 'MuseWorkbench:MessageActions' }}
          containersRequired={false}
        />
        <button
          type="button"
          className={`mw-sync-state state-${this.state.syncStatus.kind}`}
          title={this._syncStatusDetails()}
          aria-label={syncLabel}
          aria-expanded={this.state.syncDetailsOpen}
          aria-controls="mw-sync-details"
          data-testid="mailbox-sync-status"
          onClick={this._handleSyncStatusClick}
        >
          <span className="mw-sync-dot" />
          <span className="mw-sync-state-label" data-testid="mailbox-sync-label">
            {syncLabel}
          </span>
        </button>
        {this.state.syncDetailsOpen && this.state.syncStatus.failedAccountIds.length > 0 && (
          <div
            id="mw-sync-details"
            className="mw-sync-details"
            role="dialog"
            aria-label="邮箱同步详情"
          >
            <div className="mw-sync-details-title">邮箱同步详情</div>
            {this.state.syncStatus.failedAccountIds.map((id) => {
              const account = AccountStore.accountForId(id);
              const detail = account?.syncError?.error;
              const detailText =
                typeof detail === 'string'
                  ? detail
                  : account?.syncError?.code != null
                    ? String(account.syncError.code)
                    : '暂时没有更多错误信息';
              return (
                <div className="mw-sync-details-account" key={id}>
                  <strong>{account?.label || account?.name || id}</strong>
                  <div title={detailText}>{detailText}</div>
                </div>
              );
            })}
            <div className="mw-sync-details-actions">
              <button type="button" onClick={this._retryFailedAccounts}>
                重试同步
              </button>
              {this.state.syncStatus.failedAccountIds.some(
                (id) => AccountStore.accountForId(id)?.syncState === Account.SYNC_STATE_AUTH_FAILED
              ) && (
                <button type="button" onClick={this._reconnectFailedAccount}>
                  重新认证
                </button>
              )}
            </div>
          </div>
        )}
        <MuseSnapshotSyncPanel mailboxStatus={syncLabel} />
        <button
          className={`mw-tool-button${this.state.businessOpen ? ' active' : ''}`}
          title="显示或隐藏 Muse 业务信息"
          aria-label="显示或隐藏 Muse 业务信息"
          aria-pressed={this.state.businessOpen}
          onClick={this._toggleBusiness}
        >
          <Icon name="panel" />
        </button>
        <button
          className="mw-tool-button"
          title="更多选项"
          aria-label="更多选项"
          onClick={this._openMenu}
        >
          <Icon name="more" />
        </button>
      </div>
    );
  }
}
