import {
  Actions,
  DatabaseStore,
  Message,
  Thread,
  QueryResultSet,
  WorkspaceStore,
  FocusedContentStore,
  FocusedPerspectiveStore,
} from 'mailspring-exports';
import ThreadListStore from '../lib/thread-list-store';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';

const thread = (id: string, unread = false) =>
  new Thread({ id, accountId: TEST_ACCOUNT_ID, unread });

// The thread list's result sets, reduced to the three calls the store makes on them.
const resultSet = (threads: Thread[]) =>
  ({
    query: (): null => null,
    count: () => threads.length,
    offsetOfId: (id: string) => threads.findIndex((t) => t.id === id),
    modelAtOffset: (offset: number) => threads[offset],
  }) as unknown as QueryResultSet<Thread>;

describe('ThreadListStore', function () {
  it('loads exact virtual messages without applying a zero-row query limit', async function () {
    const message = new Message({
      id: 'exact-message',
      accountId: TEST_ACCOUNT_ID,
      threadId: 'exact-thread',
      subject: 'Exact synthetic message',
      date: new Date('2026-12-30T01:00:00Z'),
      from: [],
      to: [],
      draft: false,
      unread: false,
    });
    const conversation = new Thread({
      id: 'exact-thread',
      accountId: TEST_ACCOUNT_ID,
      subject: 'Exact synthetic message',
    });
    const queries: any[] = [];
    spyOn(DatabaseStore, 'run').andCallFake((query: any) => {
      queries.push(query);
      const rows = query.objectClass() === 'Message' ? [message] : [conversation];
      // Match SQLite's LIMIT 0 behavior so this test fails if the list requests zero rows.
      return Promise.resolve(query.range().limit === 0 ? [] : rows);
    });

    const source = await (ThreadListStore as any)._createFilteredDataSource(
      {
        accountIds: [TEST_ACCOUNT_ID],
        virtualFolderId: 'dir-exact-test',
        virtualMessageIds: ['exact-message'],
        uncertainMessageIds: [],
      },
      'all'
    );

    expect(queries.map((query) => query.objectClass())).toEqual(['Message', 'Thread']);
    expect(queries.every((query) => query.range().limit !== 0)).toBe(true);
    expect(source.count()).toBe(1);
    expect(source.itemsCurrentlyInViewMatching(() => true)[0].virtualMessageId).toBe(
      'exact-message'
    );
    source.cleanup();
  });

  it('refreshes a changed message list for the same virtual directory without resetting focus', function () {
    const previous: any = {
      accountIds: [TEST_ACCOUNT_ID],
      realFolderId: 'inbox',
      virtualFolderId: 'dir-a',
      virtualMessageIds: ['message-a'],
      virtualThreadView: false,
      virtualThreadId: null,
    };
    const next = { ...previous, virtualMessageIds: ['message-a', 'message-b'] };
    spyOn(FocusedPerspectiveStore, 'current').andReturn(next);
    spyOn(ThreadListStore, 'createListDataSource');
    spyOn(ThreadListStore as any, '_refreshArrayDataSource');
    ThreadListStore._lastPerspective = previous;
    const previousFilter = ThreadListStore._listFilter;
    ThreadListStore._listFilter = 'unread';

    ThreadListStore._onPerspectiveChanged();

    expect((ThreadListStore as any)._refreshArrayDataSource).toHaveBeenCalled();
    expect(ThreadListStore.createListDataSource).not.toHaveBeenCalled();
    expect(ThreadListStore._listFilter).toBe('unread');
    ThreadListStore._listFilter = previousFilter;
    ThreadListStore._lastPerspective = null;
  });

  describe('when the open thread leaves the list', function () {
    beforeEach(function () {
      this.newer = thread('newer');
      this.open = thread('open');
      this.older = thread('older');

      spyOn(Actions, 'setFocus');
      spyOn(Actions, 'setCursorPosition');
      spyOn(FocusedPerspectiveStore, 'isShowingMail').andReturn(true);
      spyOn(WorkspaceStore, 'layoutMode').andReturn('split');
      spyOn(FocusedContentStore, 'focused').andReturn(this.open);
      spyOn(FocusedContentStore, 'keyboardCursor').andReturn(null);

      this.remove = () =>
        ThreadListStore._onDataChanged({
          previous: resultSet([this.newer, this.open, this.older]),
          next: resultSet([this.newer, this.older]),
        });
    });

    it('opens the thread below and says the app chose it', function () {
      this.remove();
      expect(Actions.setFocus).toHaveBeenCalledWith({
        collection: 'thread',
        item: this.older,
        automatic: true,
      });
    });

    it('opens the thread above instead when that one is unread', function () {
      this.newer.unread = true;
      this.remove();
      expect(Actions.setFocus).toHaveBeenCalledWith({
        collection: 'thread',
        item: this.newer,
        automatic: true,
      });
    });
  });

  describe('when the Muse snapshot changes', function () {
    it('rebuilds the active virtual directory data source', function () {
      spyOn(FocusedPerspectiveStore, 'current').andReturn({
        accountIds: [TEST_ACCOUNT_ID],
        virtualFolderId: 'dir-v4-test',
      } as any);
      spyOn(ThreadListStore, 'createListDataSource');

      ThreadListStore._onMuseSnapshotChanged();

      expect(ThreadListStore.createListDataSource).toHaveBeenCalled();
    });

    it('keeps the current virtual rows and selection while exact matching is pending', function () {
      spyOn(FocusedPerspectiveStore, 'current').andReturn({
        accountIds: [TEST_ACCOUNT_ID],
        virtualFolderId: 'dir-v4-test',
      } as any);
      spyOn(MuseVirtualDirectoryStore, 'boundSnapshot').andReturn({} as any);
      spyOn(MuseVirtualDirectoryStore, 'matchesCurrentSnapshot').andReturn(false);
      spyOn(ThreadListStore, 'createListDataSource');
      spyOn(ThreadListStore as any, '_refreshArrayDataSource');

      ThreadListStore._onMuseSnapshotChanged();

      expect(ThreadListStore.createListDataSource).not.toHaveBeenCalled();
      expect((ThreadListStore as any)._refreshArrayDataSource).not.toHaveBeenCalled();
    });

    it('updates committed virtual rows without clearing focus first', function () {
      spyOn(FocusedPerspectiveStore, 'current').andReturn({
        accountIds: [TEST_ACCOUNT_ID],
        virtualFolderId: 'dir-v4-test',
      } as any);
      spyOn(MuseVirtualDirectoryStore, 'boundSnapshot').andReturn({} as any);
      spyOn(MuseVirtualDirectoryStore, 'matchesCurrentSnapshot').andReturn(true);
      spyOn(ThreadListStore, 'createListDataSource');
      spyOn(ThreadListStore as any, '_refreshArrayDataSource');

      ThreadListStore._onMuseSnapshotChanged();

      expect((ThreadListStore as any)._refreshArrayDataSource).toHaveBeenCalled();
      expect(ThreadListStore.createListDataSource).not.toHaveBeenCalled();
    });

    it('leaves a real folder data source alone', function () {
      spyOn(FocusedPerspectiveStore, 'current').andReturn({
        accountIds: [TEST_ACCOUNT_ID],
        categoriesSharedRole: () => 'inbox',
      } as any);
      spyOn(ThreadListStore, 'createListDataSource');

      ThreadListStore._onMuseSnapshotChanged();

      expect(ThreadListStore.createListDataSource).not.toHaveBeenCalled();
    });
  });
});
