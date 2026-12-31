import React from 'react';
import {
  Actions,
  AccountStore,
  FocusedPerspectiveStore,
  MailboxPerspective,
} from 'mailspring-exports';
import ThreadListStore from './thread-list-store';
import {
  exactLinkForMessage,
  loadAllIncomingMessages,
} from '../../muse-workbench/lib/workbench-data';
import { MuseListFilter } from '../../../src/thread-list-ui-utils';

const FILTERS: Array<{ id: MuseListFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'unread', label: '未读' },
  { id: 'attachments', label: '有附件' },
];

function isAllIncoming(perspective: any) {
  return perspective?.virtualFolderId === 'muse-all-incoming';
}

export default class InboxViewControls extends React.Component<
  Record<string, unknown>,
  { loadingIncoming: boolean; loadError: string | null; selectedFilter: MuseListFilter }
> {
  static displayName = 'InboxViewControls';
  private _request = 0;
  private _unlisteners: Array<() => void> = [];

  state = {
    loadingIncoming: false,
    loadError: null as string | null,
    selectedFilter: 'all' as MuseListFilter,
  };

  componentDidMount() {
    this._unlisteners = [
      ThreadListStore.listen(() => this.setState({ selectedFilter: ThreadListStore.listFilter() })),
      FocusedPerspectiveStore.listen(() => this.forceUpdate()),
    ];
  }

  private _setFilter = (filter: MuseListFilter) => {
    ThreadListStore.setListFilter(filter);
    this.setState({ selectedFilter: filter });
  };

  private _openInbox = () => {
    const accountIds = FocusedPerspectiveStore.current().accountIds;
    Actions.focusMailboxPerspective(MailboxPerspective.forInbox(accountIds));
  };

  private _openAllIncoming = async () => {
    const request = ++this._request;
    const accountId =
      FocusedPerspectiveStore.current().accountIds[0] || AccountStore.accountIds()[0];
    if (!accountId) return;
    this.setState({ loadingIncoming: true, loadError: null });
    try {
      const messages = await loadAllIncomingMessages(accountId);
      if (request !== this._request) return;
      const ids = messages.map((message) => message.id);
      const uncertainIds = messages
        .filter((message) => {
          const link = exactLinkForMessage(message.id, accountId);
          return !link || link.direction === 'unknown';
        })
        .map((message) => message.id);
      Actions.focusMailboxPerspective(
        MailboxPerspective.forMuseVirtualDirectory(
          accountId,
          'muse-all-incoming',
          'muse-all-incoming',
          '全部来信',
          ids,
          uncertainIds
        )
      );
    } catch (error) {
      if (request === this._request) {
        const detail = error instanceof Error ? error.message : String(error);
        this.setState({ loadError: detail || '加载失败，请重试。' });
      }
    } finally {
      if (request === this._request) this.setState({ loadingIncoming: false });
    }
  };

  componentWillUnmount() {
    this._request++;
    this._unlisteners.forEach((unlisten) => unlisten());
    this._unlisteners = [];
  }

  render() {
    const perspective: any = FocusedPerspectiveStore.current();
    const showInboxSwitcher = perspective?.isInbox?.() || isAllIncoming(perspective);
    const currentFilter = this.state.selectedFilter;

    return (
      <div className="muse-list-controls">
        {showInboxSwitcher && (
          <div className="muse-inbox-segments" role="tablist" aria-label="收件箱视图">
            <button
              type="button"
              role="tab"
              aria-selected={!isAllIncoming(perspective)}
              className={!isAllIncoming(perspective) ? 'active' : ''}
              onClick={this._openInbox}
            >
              收件箱
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isAllIncoming(perspective)}
              className={isAllIncoming(perspective) ? 'active' : ''}
              disabled={this.state.loadingIncoming}
              title={this.state.loadError || '显示当前账户全部有效来信'}
              aria-label={
                this.state.loadError ? `全部来信加载失败：${this.state.loadError}` : '全部来信'
              }
              onClick={this._openAllIncoming}
            >
              全部来信
            </button>
          </div>
        )}
        <div className="muse-mail-filters" role="toolbar" aria-label="邮件筛选">
          {FILTERS.map((filter) => (
            <button
              type="button"
              key={filter.id}
              aria-pressed={currentFilter === filter.id}
              className={currentFilter === filter.id ? 'active' : ''}
              onClick={() => this._setFilter(filter.id)}
            >
              {filter.label}
            </button>
          ))}
        </div>
      </div>
    );
  }
}
