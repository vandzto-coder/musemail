import {
  Rx,
  ObservableListDataSource,
  DatabaseStore,
  Thread,
  Message,
  QueryResultSet,
  QuerySubscription,
} from 'mailspring-exports';
import {
  filterToMessageIds,
  virtualMessageRowId,
  virtualMessageRows,
} from '../../../src/virtual-message-filter';
import { attachDateGroupMetadata } from '../../../src/thread-list-ui-utils';
import {
  appendThreadListDiagnostic,
  type ThreadListDiagnosticRole,
} from '../../../src/thread-list-diagnostics';

export function createVirtualMessageRow(
  thread: Thread,
  message: Message,
  virtualFolderId: string,
  uncertainMessageIds: string[] = []
) {
  const row = new Thread(thread) as any;
  row.id = virtualMessageRowId(virtualFolderId || '', message.id);
  row.virtualMessageId = message.id;
  row.virtualThreadId = thread.id;
  row.virtualFolderId = virtualFolderId;
  row.virtualIncomingUncertain = uncertainMessageIds.includes(message.id);
  row.__messages = [message];
  row.subject = message.subject || '';
  row.snippet = message.snippet || '';
  row.unread = !!message.unread;
  row.starred = !!message.starred;
  row.draft = !!message.draft;
  row.attachmentCount = (message.files || []).length;
  row.firstMessageTimestamp = message.date;
  row.lastMessageReceivedTimestamp = message.date;
  row.lastMessageSentTimestamp = message.date;
  return row;
}

export function timestampForThreadListItem(thread: any) {
  const message = thread?.virtualMessageId
    ? (thread.__messages || []).find((item) => item.id === thread.virtualMessageId)
    : null;
  if (message?.date) return message.date;
  const received = thread?.lastMessageReceivedTimestamp;
  const sent = thread?.lastMessageSentTimestamp;
  if (!received) return sent || null;
  if (!sent) return received;
  return new Date(received).getTime() >= new Date(sent).getTime() ? received : sent;
}

const _observableForThreadMessages = (id: string, initialModels: Message[]) => {
  const subscription = new QuerySubscription<Message>(
    DatabaseStore.findAll<Message>(Message, { threadId: id }),
    {
      initialModels: initialModels,
      emitResultSet: true,
    }
  );
  return Rx.Observable.fromNamedQuerySubscription(`message-${id}`, subscription);
};

const _flatMapJoiningMessages = (
  $threadsResultSet,
  virtualMessageIds: string[] | null = null,
  virtualFolderId: string | null = null,
  uncertainMessageIds: string[] = [],
  folderRole: ThreadListDiagnosticRole = 'custom'
) => {
  // DatabaseView leverages `QuerySubscription` for threads /and/ for the
  // messages on each thread, which are passed to out as `thread.__messages`.
  let $messagesResultSets = {};

  // 2. when we receive a set of threads, we check to see if we have message
  //    observables for each thread. If threads have been added to the result set,
  //    we make a single database query and load /all/ the message metadata for
  //    the new threads at once. (This is a performance optimization -it's about
  //    ~80msec faster than making 100 queries for 100 new thread ids separately.)
  return (
    $threadsResultSet
      .flatMapLatest((threadsResultSet) => {
        appendThreadListDiagnostic(
          'thread-query-result',
          {
            listKind: virtualMessageIds === null ? 'mailbox' : 'virtual',
            folderRole: virtualMessageIds === null ? folderRole : 'custom',
            count: threadsResultSet.count(),
            relatedCount: threadsResultSet.models().length,
            loaded: true,
            empty: threadsResultSet.empty(),
          },
          true
        );
        const missingIds = threadsResultSet.ids().filter((id) => !$messagesResultSets[id]);
        let promise = null;
        if (missingIds.length === 0) {
          promise = Promise.resolve([threadsResultSet, []]);
        } else {
          promise = DatabaseStore.findAll<Message>(Message, { threadId: missingIds }).then(
            (messages) => {
              appendThreadListDiagnostic(
                'thread-message-query',
                {
                  listKind: virtualMessageIds === null ? 'mailbox' : 'virtual',
                  folderRole: virtualMessageIds === null ? folderRole : 'custom',
                  count: missingIds.length,
                  relatedCount: messages.length,
                },
                true
              );
              return Promise.resolve([threadsResultSet, messages]);
            }
          );
        }
        return Rx.Observable.fromPromise(promise);
      })
      // 3. when that finishes, we group the loaded messsages by threadId and create
      //    the missing observables. Creating a query subscription would normally load
      //    an initial result set. To avoid that, we just hand new subscriptions the
      //    results we loaded in #2.
      .flatMapLatest(([threadsResultSet, messagesForNewThreads]) => {
        const messagesGrouped = {};
        for (const message of messagesForNewThreads) {
          if (messagesGrouped[message.threadId] == null) {
            messagesGrouped[message.threadId] = [];
          }
          messagesGrouped[message.threadId].push(message);
        }

        const oldSets = $messagesResultSets;
        $messagesResultSets = {};

        const sets = threadsResultSet.ids().map((id) => {
          $messagesResultSets[id] =
            oldSets[id] || _observableForThreadMessages(id, messagesGrouped[id]);
          return $messagesResultSets[id];
        });
        sets.unshift(Rx.Observable.from([threadsResultSet]));

        // 4. We use `combineLatest` to merge the message observables into a single
        //    stream (like Promise.all).  When /any/ of them emit a new result set, we
        //    trigger.
        return Rx.Observable.combineLatest(sets);
      })
      .flatMapLatest(([threadsResultSet, ...messagesResultSets]) => {
        if (virtualMessageIds !== null) {
          const messagesByThread = new Map<string, Message[]>();
          threadsResultSet.models().forEach((thread, idx) => {
            messagesByThread.set(
              thread.id,
              messagesResultSets[idx] ? messagesResultSets[idx].models() : []
            );
          });

          const rows = virtualMessageRows<Thread, Message, Thread>(
            threadsResultSet.models(),
            messagesByThread,
            virtualMessageIds,
            (thread, message) =>
              createVirtualMessageRow(thread, message, virtualFolderId || '', uncertainMessageIds)
          );

          const modelsById = {};
          const rowIds = [];
          attachDateGroupMetadata(rows, timestampForThreadListItem).forEach((row: Thread) => {
            rowIds.push(row.id);
            modelsById[row.id] = row;
          });
          appendThreadListDiagnostic(
            'thread-list-rows-built',
            {
              listKind: 'virtual',
              folderRole: 'custom',
              count: threadsResultSet.models().length,
              relatedCount: rowIds.length,
              loaded: true,
              empty: rowIds.length === 0,
            },
            true
          );
          return Rx.Observable.from([
            new QueryResultSet<Thread>({
              _offset: 0,
              _query: threadsResultSet.query(),
              _ids: rowIds,
              _modelsHash: modelsById,
            }),
          ]);
        }

        const threadsWithMessages = {};
        const ordered = threadsResultSet.models().map((thread, idx) => {
          const clone = new Thread(thread) as any;
          clone.__messages = messagesResultSets[idx] ? messagesResultSets[idx].models() : [];
          clone.__messages = filterToMessageIds(clone.__messages);
          threadsWithMessages[clone.id] = clone;
          return clone;
        });
        attachDateGroupMetadata(ordered, timestampForThreadListItem);
        appendThreadListDiagnostic(
          'thread-list-rows-built',
          {
            listKind: 'mailbox',
            folderRole,
            count: threadsResultSet.models().length,
            relatedCount: ordered.length,
            loaded: true,
            empty: ordered.length === 0,
          },
          true
        );

        return Rx.Observable.from([
          QueryResultSet.setByApplyingModels(threadsResultSet, threadsWithMessages),
        ]);
      })
  );
};

class ThreadListDataSource extends ObservableListDataSource {
  constructor(
    subscription,
    virtualMessageIds: string[] | null = null,
    virtualFolderId: string | null = null,
    uncertainMessageIds: string[] = [],
    folderRole: ThreadListDiagnosticRole = 'custom'
  ) {
    let $resultSetObservable = Rx.Observable.fromNamedQuerySubscription(
      'thread-list',
      subscription
    );
    $resultSetObservable = _flatMapJoiningMessages(
      $resultSetObservable,
      virtualMessageIds,
      virtualFolderId,
      uncertainMessageIds,
      folderRole
    );
    super($resultSetObservable, subscription.replaceRange.bind(subscription));
  }
}

export default ThreadListDataSource;
