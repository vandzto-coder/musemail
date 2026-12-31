import React from 'react';
import ReactDOM from 'react-dom';
import ReactTestUtils, { Simulate } from 'react-dom/test-utils';
import {
  Actions,
  Contact,
  FocusedPerspectiveStore,
  MailboxPerspective,
  Message,
  MessageStore,
  Thread,
} from 'mailspring-exports';
import MessageControls from '../lib/message-controls';
import { virtualMessageRowId } from '../../../src/virtual-message-filter';

describe('virtual message composer controls', () => {
  let container: HTMLDivElement;
  let previousPerspective: any;
  let control: any;
  let message: Message;
  let thread: Thread;
  let virtualRow: Thread & {
    virtualMessageId?: string;
    virtualThreadId?: string;
    virtualFolderId?: string;
  };

  const mount = (perspective: any, row: Thread = virtualRow) => {
    FocusedPerspectiveStore._current = perspective;
    control = ReactDOM.render(<MessageControls thread={row} message={message} />, container) as any;
    return container.querySelector('.primary-item') as HTMLElement;
  };

  beforeEach(() => {
    previousPerspective = FocusedPerspectiveStore._current;
    spyOn(AppEnv.config, 'get').andCallFake((key: string) =>
      key === 'core.sending.defaultReplyType' ? 'reply' : undefined
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    thread = new Thread({ id: 'real-thread-1', accountId: TEST_ACCOUNT_ID });
    message = new Message({
      id: 'exact-message-1',
      headerMessageId: '<exact-message-1@example.test>',
      threadId: thread.id,
      accountId: TEST_ACCOUNT_ID,
      from: [new Contact({ accountId: TEST_ACCOUNT_ID, email: 'sender@example.test' })],
      to: [
        new Contact({ accountId: TEST_ACCOUNT_ID, email: TEST_ACCOUNT_EMAIL }),
        new Contact({ accountId: TEST_ACCOUNT_ID, email: 'colleague@example.test' }),
      ],
      cc: [new Contact({ accountId: TEST_ACCOUNT_ID, email: 'copy@example.test' })],
      bcc: [new Contact({ accountId: TEST_ACCOUNT_ID, email: 'private-copy@example.test' })],
      replyTo: [],
      body: 'Only this exact message is quoted.',
      subject: 'Exact source subject',
      date: new Date('2026-01-01T00:00:00Z'),
      files: [],
      draft: false,
    });
    spyOn(message, 'canReplyAll').andReturn(true);
    virtualRow = new Thread({
      id: virtualMessageRowId('virtual-project', message.id),
      accountId: TEST_ACCOUNT_ID,
      subject: message.subject,
    }) as any;
    virtualRow.virtualMessageId = message.id;
    virtualRow.virtualThreadId = thread.id;
    virtualRow.virtualFolderId = 'virtual-project';
  });

  afterEach(() => {
    ReactDOM.unmountComponentAtNode(container);
    container.remove();
    FocusedPerspectiveStore._current = previousPerspective;
  });

  const virtualPerspective = (id = 'virtual-project') =>
    MailboxPerspective.forMuseVirtualDirectory(
      TEST_ACCOUNT_ID,
      'inbox-folder',
      id,
      'Virtual test folder',
      [message.id]
    );

  it('clicks Reply with the real Thread ID, exact Message, and popout mode in a virtual directory', () => {
    const primary = mount(virtualPerspective());
    const composeReply = spyOn(Actions, 'composeReply');

    ReactTestUtils.act(() => Simulate.click(primary));

    expect(composeReply).toHaveBeenCalledWith({
      threadId: thread.id,
      message,
      type: 'reply',
      behavior: 'prefer-existing-if-pristine',
      requireExactMessage: true,
      popout: true,
    });
  });

  it('uses the selected exact Message for Reply All and preserves native BCC exclusion', () => {
    mount(virtualPerspective());
    const composeReply = spyOn(Actions, 'composeReply');
    const replyAll = control
      ._items()
      .find((item: any) => item.image === 'ic-dropdown-replyall.png');

    expect(replyAll).toBeDefined();
    replyAll.select();

    expect(composeReply).toHaveBeenCalledWith({
      threadId: thread.id,
      message,
      type: 'reply-all',
      behavior: 'prefer-existing-if-pristine',
      requireExactMessage: true,
      popout: true,
    });
    const replyAllRecipients = message.participantsForReplyAll();
    expect(
      replyAllRecipients.to
        .concat(replyAllRecipients.cc)
        .some((c) => c.email === message.bcc[0].email)
    ).toBe(false);
  });

  it('keeps a real-folder reply inline', () => {
    const primary = mount({ accountIds: [TEST_ACCOUNT_ID] }, thread);
    const composeReply = spyOn(Actions, 'composeReply');

    ReactTestUtils.act(() => Simulate.click(primary));

    expect(composeReply).toHaveBeenCalledWith({
      thread,
      message,
      type: 'reply',
      behavior: 'prefer-existing-if-pristine',
    });
  });

  it('opens a full-conversation reply inline and still targets a real Message', () => {
    const fullConversation = MailboxPerspective.forMuseFullConversation(
      TEST_ACCOUNT_ID,
      'inbox-folder',
      'virtual-project',
      'Virtual test folder',
      thread.id,
      message.id,
      [message.id]
    );
    const primary = mount(fullConversation, thread);
    const composeReply = spyOn(Actions, 'composeReply');

    ReactTestUtils.act(() => Simulate.click(primary));

    expect(composeReply).toHaveBeenCalledWith({
      threadId: thread.id,
      message,
      type: 'reply',
      behavior: 'prefer-existing-if-pristine',
      requireExactMessage: true,
    });
  });

  it('opens a virtual forward from the exact Message in a popout', () => {
    mount(virtualPerspective());
    const composeForward = spyOn(Actions, 'composeForward');
    const forward = control._items().find((item: any) => item.image === 'ic-dropdown-forward.png');

    expect(forward).toBeDefined();
    forward.select();

    expect(composeForward).toHaveBeenCalledWith({
      threadId: thread.id,
      message,
      requireExactMessage: true,
      popout: true,
    });
  });

  it('uses the exact-message popout route for the All incoming perspective', () => {
    const folderId = 'muse-all-incoming';
    const perspective = MailboxPerspective.forMuseVirtualDirectory(
      TEST_ACCOUNT_ID,
      'inbox-folder',
      folderId,
      'All incoming',
      [message.id]
    );
    const row = new Thread({
      id: virtualMessageRowId(folderId, message.id),
      accountId: TEST_ACCOUNT_ID,
      subject: message.subject,
    }) as any;
    row.virtualMessageId = message.id;
    row.virtualThreadId = thread.id;
    row.virtualFolderId = folderId;
    const primary = mount(perspective, row);
    const composeReply = spyOn(Actions, 'composeReply');

    ReactTestUtils.act(() => Simulate.click(primary));

    expect(composeReply).toHaveBeenCalledWith({
      threadId: thread.id,
      message,
      type: 'reply',
      behavior: 'prefer-existing-if-pristine',
      requireExactMessage: true,
      popout: true,
    });
  });

  it('marks only the selected exact Message unread from the virtual controls', () => {
    mount(virtualPerspective());
    const queueTask = spyOn(Actions, 'queueTask');

    control._onToggleUnread();

    const task = (queueTask as any).mostRecentCall.args[0];
    expect(task.messageIds).toEqual([message.id]);
    expect(task.threadIds).toEqual([]);
    expect(task.unread).toBe(true);
  });

  it('does not auto-mark a virtual single-message thread read when opened', () => {
    const previousThread = MessageStore._thread;
    MessageStore._thread = new Thread({
      id: thread.id,
      accountId: TEST_ACCOUNT_ID,
      unread: true,
    });
    FocusedPerspectiveStore._current = virtualPerspective() as any;
    const queueTask = spyOn(Actions, 'queueTask');

    try {
      MessageStore._markAsRead();
      expect(queueTask).not.toHaveBeenCalled();
    } finally {
      MessageStore._thread = previousThread;
    }
  });
});
