import {
  disabledVirtualThreadCommandHandlers,
  filterToMessageIds,
  incomingLocalMessageIds,
  messageQuerySelector,
  resolveVirtualConversationActionTarget,
  threadOperationAllowed,
  virtualMessageRowId,
  virtualMessageRows,
  virtualThreadOperationCommands,
} from '../src/virtual-message-filter';

describe('virtual mailbox message filtering', () => {
  const threadMessages = [
    { id: 'message-a', subject: 'matched message' },
    { id: 'message-b', subject: 'another message in the same thread' },
    { id: 'message-c', subject: 'also in the same thread' },
  ];

  it('shows only the explicitly associated message from an aggregated thread', () => {
    expect(filterToMessageIds(threadMessages, ['message-b']).map((message) => message.id)).toEqual([
      'message-b',
    ]);
  });

  it('builds All Incoming from real incoming folder placements, deduplicates and excludes outbound/system folders', () => {
    const messages = [
      { id: 'inbox-copy', accountId: 'a', folders: { inbox: 1 } },
      { id: 'moved-copy', accountId: 'a', folders: { customer: 1 } },
      { id: 'multi-placement', accountId: 'a', folders: { inbox: 1, customer: 1 } },
      { id: 'sent-copy', accountId: 'a', folders: { sent: 1 } },
      { id: 'draft', accountId: 'a', folders: { drafts: 1 }, draft: true },
      { id: 'spam', accountId: 'a', folders: { spam: 1 } },
      { id: 'trash', accountId: 'a', folders: { trash: 1 } },
      { id: 'other-account', accountId: 'b', folders: { inbox: 1 } },
      { id: 'explicit-outbound', accountId: 'a', folders: { customer: 1 } },
    ];
    const ids = incomingLocalMessageIds(
      messages,
      'a',
      [
        { id: 'inbox', role: 'inbox' },
        { id: 'customer', role: 'user' },
        { id: 'sent', role: 'sent' },
        { id: 'drafts', role: 'drafts' },
        { id: 'spam', role: 'spam' },
        { id: 'trash', role: 'trash' },
      ],
      new Set(['explicit-outbound'])
    );
    expect(ids).toEqual(['inbox-copy', 'moved-copy', 'multi-placement']);
  });

  it('shows several explicitly associated messages and nothing else from that thread', () => {
    expect(
      filterToMessageIds(threadMessages, ['message-a', 'message-c']).map((message) => message.id)
    ).toEqual(['message-a', 'message-c']);
  });

  it('shows no messages while a virtual folder has no resolved local mappings', () => {
    expect(filterToMessageIds(threadMessages, [])).toEqual([]);
  });

  it('keeps normal thread display behavior outside a virtual folder', () => {
    expect(filterToMessageIds(threadMessages).map((message) => message.id)).toEqual([
      'message-a',
      'message-b',
      'message-c',
    ]);
  });

  it('creates one list row for each exact message, including multiple messages in one thread', () => {
    const threads = [{ id: 'thread-a' }, { id: 'thread-b' }];
    const messagesByThread = new Map([
      [
        'thread-a',
        [
          { id: 'unlinked', date: new Date('2025-01-01T10:00:00Z'), subject: 'unlinked' },
          { id: 'linked-a', date: new Date('2025-01-01T12:00:00Z'), subject: 'first linked' },
          { id: 'linked-b', date: new Date('2025-01-01T13:00:00Z'), subject: 'second linked' },
        ],
      ],
      [
        'thread-b',
        [{ id: 'linked-c', date: new Date('2025-01-01T11:00:00Z'), subject: 'third linked' }],
      ],
    ]);

    const rows = virtualMessageRows(
      threads,
      messagesByThread,
      ['linked-a', 'linked-b', 'linked-c'],
      (thread, message) => ({
        threadId: thread.id,
        messageId: message.id,
        subject: message.subject,
      })
    );

    expect(rows).toEqual([
      { threadId: 'thread-a', messageId: 'linked-b', subject: 'second linked' },
      { threadId: 'thread-a', messageId: 'linked-a', subject: 'first linked' },
      { threadId: 'thread-b', messageId: 'linked-c', subject: 'third linked' },
    ]);
  });

  it('queries only the focused Message ID in virtual mode and keeps thread queries unchanged', () => {
    expect(messageQuerySelector({ id: 'virtual-row', virtualMessageId: 'local-message' })).toEqual({
      id: 'local-message',
    });
    expect(messageQuerySelector({ id: 'real-thread' })).toEqual({ threadId: 'real-thread' });
    expect(messageQuerySelector(null)).toBeNull();
  });

  it('blocks thread-level write operations in virtual mode', () => {
    let queuedTasks = 0;
    if (threadOperationAllowed({ virtualFolderId: 'virtual-customer' })) queuedTasks += 1;
    expect(queuedTasks).toBe(0);
    expect(threadOperationAllowed({})).toBe(true);
  });

  it('allows exact Message actions in an explicitly opened full conversation', () => {
    const perspective = {
      virtualThreadView: true,
      virtualThreadId: 'thread-real',
      accountIds: ['account-a'],
    };
    const row = { id: 'thread-real' };
    const exact = {
      id: 'message-b',
      accountId: 'account-a',
      threadId: 'thread-real',
      draft: false,
    };
    const sibling = { ...exact, id: 'message-c' };

    expect(resolveVirtualConversationActionTarget(row, exact, perspective)).toEqual({
      accountId: 'account-a',
      messageId: 'message-b',
      threadId: 'thread-real',
    });
    expect(resolveVirtualConversationActionTarget(row, sibling, perspective).messageId).toBe(
      'message-c'
    );
    expect(
      resolveVirtualConversationActionTarget(row, { ...exact, draft: true }, perspective)
    ).toBeNull();
    expect(
      resolveVirtualConversationActionTarget(row, exact, {
        ...perspective,
        virtualThreadId: 'other',
      })
    ).toBeNull();
  });

  it('registers no-op handlers for every thread-scoped command in virtual mode', () => {
    const handlers = disabledVirtualThreadCommandHandlers();
    expect(Object.keys(handlers).sort()).toEqual([...virtualThreadOperationCommands].sort());

    for (const command of virtualThreadOperationCommands) {
      expect(handlers[command]()).toBeUndefined();
    }
  });

  it('generates stable row identities scoped by virtual directory and Message', () => {
    expect(virtualMessageRowId('dir-a', 'message-a')).toBe('muse-virtual-message:dir-a:message-a');
    expect(virtualMessageRowId('dir-b', 'message-a')).not.toBe(
      virtualMessageRowId('dir-a', 'message-a')
    );
  });
});
