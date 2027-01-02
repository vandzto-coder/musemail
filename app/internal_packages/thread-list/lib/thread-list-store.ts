import MailspringStore from 'mailspring-store';

import {
  Rx,
  Actions,
  DatabaseStore,
  Message,
  Thread,
  QueryResultSet,
  WorkspaceStore,
  FocusedContentStore,
  FocusedPerspectiveStore,
} from 'mailspring-exports';
import { ListTabular, ListDataSource } from 'mailspring-component-kit';
import ThreadListDataSource, {
  createVirtualMessageRow,
  timestampForThreadListItem,
} from './thread-list-data-source';
import { isVirtualMessagePerspective } from '../../../src/virtual-message-filter';
import { attachDateGroupMetadata, MuseListFilter } from '../../../src/thread-list-ui-utils';
import {
  appendThreadListDiagnostic,
  type ThreadListDiagnosticRole,
} from '../../../src/thread-list-diagnostics';
import * as Utils from '../../../src/flux/models/utils';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';

class ThreadListStore extends MailspringStore {
  _dataSource?: ListDataSource;
  _dataSourceUnlisten: () => void;
  _listFilter: MuseListFilter = 'all';
  _filterGeneration = 0;
  _filterRefreshTimer: NodeJS.Timeout | null = null;
  _lastPerspective: any = null;

  constructor() {
    super();
    this.listenTo(FocusedPerspectiveStore, this._onPerspectiveChanged);
    this.listenTo(DatabaseStore, this._onDatabaseChanged);
    this.listenTo(MuseVirtualDirectoryStore, this._onMuseSnapshotChanged);
    this.createListDataSource();
  }

  dataSource = () => {
    return this._dataSource;
  };

  listFilter = () => this._listFilter;

  setListFilter = (filter: MuseListFilter) => {
    if (!['all', 'unread', 'attachments'].includes(filter) || filter === this._listFilter) return;
    this._listFilter = filter;
    this.createListDataSource();
  };

  _onMuseSnapshotChanged = () => {
    if (isVirtualMessagePerspective(FocusedPerspectiveStore.current())) {
      const bound = MuseVirtualDirectoryStore.boundSnapshot();
      if (bound && !MuseVirtualDirectoryStore.matchesCurrentSnapshot()) {
        // Keep the committed virtual rows and their selection until the replacement snapshot
        // has finished exact matching. createListDataSource() clears focus before its async
        // query, which otherwise closes the reader during every snapshot update.
        return;
      }
      if (bound) {
        this._refreshArrayDataSource();
      } else {
        this.createListDataSource();
      }
    }
  };

  createListDataSource = () => {
    const generation = ++this._filterGeneration;
    if (typeof this._dataSourceUnlisten === 'function') {
      this._dataSourceUnlisten();
      this._dataSourceUnlisten = null;
    }

    if (this._dataSource) {
      this._dataSource.cleanup();
      this._dataSource = null;
    }

    const perspective: any = FocusedPerspectiveStore.current();
    this._lastPerspective = perspective;
    const virtual = isVirtualMessagePerspective(perspective);
    const categories = perspective?.categories?.() || [];
    const role = perspective?.categoriesSharedRole?.() || categories[0]?.role || 'custom';
    const safeRole: ThreadListDiagnosticRole = [
      'inbox',
      'sent',
      'archive',
      'drafts',
      'spam',
      'trash',
      'snoozed',
    ].includes(role)
      ? role
      : categories.length > 0
        ? 'custom'
        : 'none';
    const listKind = virtual ? 'virtual' : categories.length > 0 ? 'mailbox' : 'other';
    appendThreadListDiagnostic('list-source-started', {
      listKind,
      folderRole: virtual ? 'custom' : safeRole,
      filter: this._listFilter,
    });
    if (this._listFilter !== 'all' || isVirtualMessagePerspective(perspective)) {
      this._dataSource = new ListTabular.DataSource.Empty();
      this.trigger(this);
      Actions.setFocus({ collection: 'thread', item: null });
      this._createFilteredDataSource(perspective, this._listFilter)
        .then((dataSource) => {
          if (generation !== this._filterGeneration) {
            dataSource.cleanup();
            return;
          }
          this._dataSource?.cleanup();
          this._dataSource = dataSource;
          appendThreadListDiagnostic('array-source-ready', {
            listKind,
            folderRole: virtual ? 'custom' : safeRole,
            filter: this._listFilter,
            count: dataSource.count(),
            loaded: dataSource.loaded(),
            empty: dataSource.empty(),
          });
          this._dataSourceUnlisten = this._dataSource.listen(this._onDataChanged, this);
          this.trigger(this);
        })
        .catch((error) => {
          if (generation !== this._filterGeneration) return;
          console.error('Muse Workbench: could not build the filtered message list.', error);
          appendThreadListDiagnostic('array-source-error', {
            listKind,
            folderRole: virtual ? 'custom' : safeRole,
            filter: this._listFilter,
          });
          this._dataSource?.cleanup();
          this._dataSource = new ListTabular.DataSource.Empty();
          this.trigger(this);
        });
      return;
    }

    const threadsSubscription = perspective.threads();
    if (threadsSubscription) {
      this._dataSource = new ThreadListDataSource(
        threadsSubscription,
        Array.isArray(perspective.virtualMessageIds) ? perspective.virtualMessageIds : null,
        perspective.virtualFolderId || null,
        perspective.uncertainMessageIds || [],
        safeRole
      );
      this._dataSourceUnlisten = this._dataSource.listen(this._onDataChanged, this);
      appendThreadListDiagnostic('thread-source-created', {
        listKind,
        folderRole: safeRole,
        filter: this._listFilter,
        count: this._dataSource.count(),
        loaded: this._dataSource.loaded(),
        empty: this._dataSource.empty(),
      });
    } else {
      this._dataSource = new ListTabular.DataSource.Empty();
      appendThreadListDiagnostic('thread-source-missing', {
        listKind,
        folderRole: safeRole,
        filter: this._listFilter,
      });
    }

    this.trigger(this);
    Actions.setFocus({ collection: 'thread', item: null });
  };

  private async _createFilteredDataSource(perspective: any, filter: MuseListFilter) {
    const dataSource = new ListTabular.DataSource.DumbArrayDataSource();
    const matchesMessage = (message: Message) => {
      if (filter === 'unread') return !!message.unread;
      if (filter === 'attachments') return Utils.showIconForAttachments(message.files || []);
      return true;
    };

    if (isVirtualMessagePerspective(perspective)) {
      const virtualMessageIds = [...new Set<string>(perspective.virtualMessageIds || [])];
      if (virtualMessageIds.length === 0) return dataSource;
      const messages = await DatabaseStore.findAll<Message>(Message).where(
        Message.attributes.id.in(virtualMessageIds)
      );
      const visibleMessages = messages
        .filter(
          (message) =>
            perspective.accountIds.includes(message.accountId) &&
            virtualMessageIds.includes(message.id) &&
            !message.draft &&
            !message.isHidden() &&
            matchesMessage(message)
        )
        .sort((left, right) => {
          const leftDate = left.date instanceof Date ? left.date.getTime() : Number(left.date) || 0;
          const rightDate =
            right.date instanceof Date ? right.date.getTime() : Number(right.date) || 0;
          return rightDate - leftDate || left.id.localeCompare(right.id);
        });
      appendThreadListDiagnostic('virtual-message-query', {
        listKind: 'virtual',
        folderRole: 'custom',
        filter,
        count: messages.length,
        relatedCount: visibleMessages.length,
      });
      if (visibleMessages.length === 0) return dataSource;
      const threadIds = [...new Set(visibleMessages.map((message) => message.threadId))];
      const threads = await DatabaseStore.findAll<Thread>(Thread).where(
        Thread.attributes.id.in(threadIds)
      );
      const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
      const uncertainIds = perspective.uncertainMessageIds || [];
      const rows = visibleMessages
        .map((message) => {
          const thread = threadsById.get(message.threadId);
          return thread
            ? createVirtualMessageRow(
                thread,
                message,
                perspective.virtualFolderId || '',
                uncertainIds
              )
            : null;
        })
        .filter(Boolean);
      dataSource.setItems(attachDateGroupMetadata(rows, timestampForThreadListItem));
      appendThreadListDiagnostic('virtual-row-build', {
        listKind: 'virtual',
        folderRole: 'custom',
        filter,
        count: visibleMessages.length,
        relatedCount: rows.length,
        loaded: true,
        empty: rows.length === 0,
      });
      return dataSource;
    }

    const categories = perspective.categories?.() || [];
    const role = perspective?.categoriesSharedRole?.() || categories[0]?.role || 'custom';
    const safeRole: ThreadListDiagnosticRole = [
      'inbox',
      'sent',
      'archive',
      'drafts',
      'spam',
      'trash',
      'snoozed',
    ].includes(role)
      ? role
      : categories.length > 0
        ? 'custom'
        : 'none';
    let query;
    if (categories.length > 0) {
      query = DatabaseStore.findAll<Thread>(Thread).where(
        Thread.attributes.categories.containsAny(categories.map((category) => category.id))
      );
      if (!['spam', 'trash'].includes(perspective.categoriesSharedRole?.())) {
        query.where({ inAllMail: true });
      }
      if (perspective.isSent?.())
        query.order(Thread.attributes.lastMessageSentTimestamp.descending());
      else query.order(Thread.attributes.lastMessageReceivedTimestamp.descending());
    } else {
      const liveSubscription = perspective.threads();
      query = liveSubscription.query().clone();
      liveSubscription.cancelPendingUpdate?.();
    }

    const threads = await query;
    appendThreadListDiagnostic('filtered-thread-query', {
      listKind: categories.length > 0 ? 'mailbox' : 'other',
      folderRole: safeRole,
      filter,
      count: threads.length,
    });
    const visibleThreads = threads.filter((thread) =>
      filter === 'unread'
        ? thread.unread
        : filter === 'attachments'
          ? thread.attachmentCount > 0
          : true
    );
    if (visibleThreads.length === 0) return dataSource;
    const threadIds = visibleThreads.map((thread) => thread.id);
    const messages = await DatabaseStore.findAll<Message>(Message).where(
      Message.attributes.threadId.in(threadIds)
    );
    const messagesByThread = new Map<string, Message[]>();
    messages.forEach((message) => {
      const group = messagesByThread.get(message.threadId) || [];
      group.push(message);
      messagesByThread.set(message.threadId, group);
    });
    const rows = visibleThreads.map((thread) => {
      const row: any = new Thread(thread);
      row.__messages = messagesByThread.get(thread.id) || [];
      return row;
    });
    dataSource.setItems(attachDateGroupMetadata(rows, timestampForThreadListItem));
    appendThreadListDiagnostic('filtered-row-build', {
      listKind: categories.length > 0 ? 'mailbox' : 'other',
      folderRole: safeRole,
      filter,
      count: visibleThreads.length,
      relatedCount: rows.length,
      loaded: true,
      empty: rows.length === 0,
    });
    return dataSource;
  }

  _onDatabaseChanged = (change: any) => {
    if (
      (this._listFilter === 'all' &&
        !isVirtualMessagePerspective(FocusedPerspectiveStore.current())) ||
      (change.objectClass !== Message && change.objectClass !== Thread)
    ) {
      return;
    }
    if (this._filterRefreshTimer) clearTimeout(this._filterRefreshTimer);
    this._filterRefreshTimer = setTimeout(() => {
      this._filterRefreshTimer = null;
      this._refreshArrayDataSource();
    }, 150);
  };

  private _refreshArrayDataSource() {
    const source: any = this._dataSource;
    if (typeof source?.setItems !== 'function') {
      this.createListDataSource();
      return;
    }
    const perspective = FocusedPerspectiveStore.current();
    const filter = this._listFilter;
    const focusedBeforeRefresh = FocusedContentStore.focused('thread');
    const generation = ++this._filterGeneration;
    this._createFilteredDataSource(perspective, filter)
      .then((nextSource) => {
        if (generation !== this._filterGeneration || source !== this._dataSource) {
          nextSource.cleanup();
          return;
        }
        const items = nextSource.itemsCurrentlyInViewMatching(() => true);
        nextSource.cleanup();
        const visibleIds = new Set(items.map((item) => item.id));
        const selected = source.selection.items();
        source.selection.remove(selected.filter((item) => !visibleIds.has(item.id)));
        source.setItems(items);
        appendThreadListDiagnostic('array-source-refreshed', {
          listKind: isVirtualMessagePerspective(perspective) ? 'virtual' : 'mailbox',
          filter,
          count: items.length,
          loaded: true,
          empty: items.length === 0,
        });

        if (focusedBeforeRefresh) {
          // setItems can synchronously emit a selection change and clear FocusedContentStore.
          // Restore from the row captured before replacing the array so a still-visible exact
          // virtual Message keeps its reader selection.
          const current = items.find((item) => item.id === focusedBeforeRefresh.id);
          if (current) {
            Actions.setFocus({ collection: 'thread', item: current, automatic: true });
          } else {
            Actions.setFocus({ collection: 'thread', item: items[0] || null, automatic: true });
          }
        }
        this.trigger(this);
      })
      .catch((error) => {
        if (generation === this._filterGeneration && source === this._dataSource) {
          console.error('Muse Workbench: could not refresh the filtered message list.', error);
        }
      });
  }

  selectionObservable = () => {
    return Rx.Observable.fromListSelection<Thread>(this);
  };

  // Inbound Events

  _onPerspectiveChanged = () => {
    const nextPerspective: any = FocusedPerspectiveStore.current();
    const previousPerspective = this._lastPerspective;
    const sameVirtualDirectory =
      isVirtualMessagePerspective(previousPerspective) &&
      isVirtualMessagePerspective(nextPerspective) &&
      previousPerspective.virtualFolderId === nextPerspective.virtualFolderId &&
      previousPerspective.realFolderId === nextPerspective.realFolderId &&
      previousPerspective.virtualThreadView === nextPerspective.virtualThreadView &&
      previousPerspective.virtualThreadId === nextPerspective.virtualThreadId &&
      previousPerspective.accountIds.length === nextPerspective.accountIds.length &&
      previousPerspective.accountIds.every((accountId: string) =>
        nextPerspective.accountIds.includes(accountId)
      );
    this._lastPerspective = nextPerspective;
    if (sameVirtualDirectory) {
      // SidebarStore rebuilds the selected virtual perspective when Muse changes its exact
      // message list. Updating that list is not a user navigation and must keep the reader.
      this._refreshArrayDataSource();
      return;
    }
    this._listFilter = 'all';
    this.createListDataSource();
  };

  _onDataChanged = ({
    previous,
    next,
  }: { previous?: QueryResultSet<Thread>; next?: QueryResultSet<Thread> } = {}) => {
    // This code keeps the focus and keyboard cursor in sync with the thread list.
    // When the thread list changes, it looks to see if the focused thread is gone,
    // or no longer matches the query criteria and advances the focus to the next
    // thread.

    // This means that removing a thread from view in any way causes selection
    // to advance to the adjacent thread. Nice and declarative.
    if (previous && next) {
      const focused = FocusedContentStore.focused('thread');
      const keyboard = FocusedContentStore.keyboardCursor('thread') as Thread | null;
      const viewModeAutofocuses =
        FocusedPerspectiveStore.isShowingMail() &&
        (WorkspaceStore.layoutMode() === 'split' || WorkspaceStore.topSheet().root === true);

      const nextQ = next.query();
      const matchers = nextQ && nextQ.matchers();

      const focusedIndex = focused ? previous.offsetOfId(focused.id) : -1;
      const keyboardIndex = keyboard ? previous.offsetOfId(keyboard.id) : -1;

      const nextItemFromIndex = (i: number) => {
        let nextIndex;
        if (
          i > 0 &&
          ((next.modelAtOffset(i - 1) && next.modelAtOffset(i - 1).unread) || i >= next.count())
        ) {
          nextIndex = i - 1;
        } else {
          nextIndex = i;
        }

        // May return null if no thread is loaded at the next index
        return next.modelAtOffset(nextIndex);
      };

      const notInSet = function (model: Thread) {
        if (isVirtualMessagePerspective(FocusedPerspectiveStore.current())) {
          return next.offsetOfId(model.id) === -1;
        }
        // A search's matchers say every thread matches; its results list every thread that does.
        if (matchers && nextQ.matchersCanEvaluate()) {
          return model.matches(matchers) === false;
        } else {
          return next.offsetOfId(model.id) === -1;
        }
      };

      if (viewModeAutofocuses && focused && notInSet(focused)) {
        Actions.setFocus({
          collection: 'thread',
          item: nextItemFromIndex(focusedIndex),
          automatic: true,
        });
      }

      if (keyboard && notInSet(keyboard)) {
        Actions.setCursorPosition({
          collection: 'thread',
          item: nextItemFromIndex(keyboardIndex),
        });
      }
    }
  };
}

export default new ThreadListStore();
