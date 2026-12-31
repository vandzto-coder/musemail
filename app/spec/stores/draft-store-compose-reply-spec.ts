import { Thread, Message, DraftStore, DatabaseStore } from 'mailspring-exports';
import DraftFactory from '../../src/flux/stores/draft-factory';

const flushPromises = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('DraftStore._onComposeReply', () => {
  const thread = new Thread({ id: 'thread-1', accountId: TEST_ACCOUNT_ID });
  const message = new Message({
    id: 'message-1',
    threadId: 'thread-1',
    accountId: TEST_ACCOUNT_ID,
  });
  const draft = new Message({ headerMessageId: 'reply-1', draft: true });
  const args = { thread, message, type: 'reply' as const, behavior: 'prefer-existing' as const };

  beforeEach(() => {
    DraftStore._pendingReplies.clear();
    DraftStore._pendingForwards.clear();
    DraftStore._recentPopoutComposers.clear();
    spyOn(DraftStore, '_modelifyContext').andCallFake(async () => ({ thread, message }));
    spyOn(DraftFactory, 'createOrUpdateDraftForReply').andCallFake(async () => draft);
    // A local save that never completes, as when the sync engine isn't answering.
    spyOn(DraftStore, '_finalizeAndPersistNewMessage').andReturn(new Promise(() => {}));
  });

  it('creates one reply when the same reply is requested twice at once', async () => {
    DraftStore._onComposeReply(args);
    DraftStore._onComposeReply(args);
    await flushPromises();
    expect((DraftFactory.createOrUpdateDraftForReply as any).callCount).toBe(1);
    expect((DraftStore._finalizeAndPersistNewMessage as any).callCount).toBe(1);
  });

  it('does not keep a request that failed before its first await', async () => {
    (DraftStore._modelifyContext as any).andCallFake(() => {
      throw new Error('no thread');
    });
    let error = null;
    await DraftStore._onComposeReply(args).catch((e) => (error = e));
    expect(error.message).toBe('no thread');
    expect(DraftStore._pendingReplies.size).toBe(0);
  });

  it('stops sharing once the draft has a session, even if its save never completes', async () => {
    DraftStore._onComposeReply(args);
    await flushPromises();
    expect(DraftStore._pendingReplies.size).toBe(0);
    DraftStore._onComposeReply(args);
    await flushPromises();
    expect((DraftFactory.createOrUpdateDraftForReply as any).callCount).toBe(2);
  });

  it('passes the selected real message and real thread into a popout reply', async () => {
    (DraftStore._finalizeAndPersistNewMessage as any).andReturn(
      Promise.resolve({ headerMessageId: draft.headerMessageId, draft })
    );

    await DraftStore._onComposeReply({
      threadId: thread.id,
      message,
      popout: true,
      type: 'reply-all',
      behavior: 'prefer-existing-if-pristine',
    });

    expect(DraftStore._modelifyContext).toHaveBeenCalledWith({
      thread: undefined,
      threadId: thread.id,
      message,
      messageId: undefined,
    });
    expect(DraftFactory.createOrUpdateDraftForReply).toHaveBeenCalledWith({
      thread,
      message,
      type: 'reply-all',
      behavior: 'prefer-existing-if-pristine',
    });
    expect(DraftStore._finalizeAndPersistNewMessage).toHaveBeenCalledWith(draft, { popout: true });
  });

  it('reopens the same recent popout for a rapid repeat instead of creating another reply', async () => {
    (DraftStore._finalizeAndPersistNewMessage as any).andReturn(
      Promise.resolve({ headerMessageId: draft.headerMessageId, draft })
    );
    spyOn(DraftStore, '_onPopoutDraft').andReturn(Promise.resolve());
    const request = {
      threadId: thread.id,
      message,
      popout: true,
      type: 'reply' as const,
      behavior: 'prefer-existing-if-pristine' as const,
    };

    await DraftStore._onComposeReply(request);
    DraftStore._draftSessions[draft.headerMessageId] = { draft: () => draft } as any;
    await DraftStore._onComposeReply(request);

    expect((DraftFactory.createOrUpdateDraftForReply as any).callCount).toBe(1);
    expect(DraftStore._onPopoutDraft).toHaveBeenCalledWith(draft.headerMessageId);
  });

  it('reports a missing real Thread instead of silently returning', async () => {
    (DraftStore._modelifyContext as any).andCallFake(async () => ({ thread: null, message }));
    let error: Error = null;

    await DraftStore._onComposeReply(args).catch((err) => (error = err));

    expect(error && error.message).toBe(
      'The selected message or its conversation is no longer available.'
    );
    expect(DraftFactory.createOrUpdateDraftForReply).not.toHaveBeenCalled();
  });

  it('refuses the latest-message fallback for an exact-message reply', async () => {
    let error: Error = null;
    await DraftStore._onComposeReply({
      threadId: thread.id,
      requireExactMessage: true,
      type: 'reply',
      behavior: 'prefer-existing',
    } as any).catch((err) => (error = err));

    expect(error && error.message).toBe('The selected message is no longer available.');
    expect(DraftStore._modelifyContext).not.toHaveBeenCalled();
    expect(DraftFactory.createOrUpdateDraftForReply).not.toHaveBeenCalled();
  });

  it('rejects an exact-message reply if resolution returns a different Message', async () => {
    const otherMessage = new Message({
      id: 'other-message',
      threadId: thread.id,
      accountId: TEST_ACCOUNT_ID,
    });
    (DraftStore._modelifyContext as any).andCallFake(async () => ({
      thread,
      message: otherMessage,
    }));
    let error: Error = null;

    await DraftStore._onComposeReply({
      threadId: thread.id,
      message,
      requireExactMessage: true,
      type: 'reply-all',
      behavior: 'prefer-existing',
    } as any).catch((err) => (error = err));

    expect(error && error.message).toBe(
      'The selected message no longer belongs to this conversation.'
    );
    expect(DraftFactory.createOrUpdateDraftForReply).not.toHaveBeenCalled();
  });

  it('shares a repeated forward request while its first draft is being opened', async () => {
    const forwardDraft = new Message({ headerMessageId: 'forward-1', draft: true });
    let finish: (value: any) => void;
    spyOn(DraftFactory, 'createDraftForForward').andReturn(Promise.resolve(forwardDraft));
    (DraftStore._finalizeAndPersistNewMessage as any).andCallFake(
      () => new Promise((resolve) => (finish = resolve))
    );
    const request = { threadId: thread.id, message, popout: true };

    const first = DraftStore._onComposeForward(request);
    const second = DraftStore._onComposeForward(request);
    await flushPromises();
    expect((DraftFactory.createDraftForForward as any).callCount).toBe(1);
    expect((DraftStore._finalizeAndPersistNewMessage as any).callCount).toBe(1);
    finish({ headerMessageId: forwardDraft.headerMessageId, draft: forwardDraft });
    await Promise.all([first, second]);
  });

  it('requires one explicit Message for a virtual forward', async () => {
    spyOn(DraftFactory, 'createDraftForForward');
    let error: Error = null;
    await DraftStore._onComposeForward({
      threadId: thread.id,
      requireExactMessage: true,
      popout: true,
    } as any).catch((err) => (error = err));

    expect(error && error.message).toBe('The selected message is no longer available.');
    expect(DraftStore._modelifyContext).not.toHaveBeenCalled();
    expect(DraftFactory.createDraftForForward).not.toHaveBeenCalled();
  });

  it('shows a visible error when a compose action cannot resolve its real Thread', async () => {
    (DraftStore._modelifyContext as any).andCallFake(async () => ({ thread: null, message }));
    spyOn(AppEnv, 'showErrorDialog');

    await DraftStore._onComposeReplyAction(args);

    expect(AppEnv.showErrorDialog).toHaveBeenCalled();
    expect((AppEnv.showErrorDialog as any).mostRecentCall.args[0].title).toBe(
      'Could not open the composer'
    );
  });
});

describe('DraftStore._modelifyContext', () => {
  it('answers the newest received message, not a newer unsent reply, given only a thread', async () => {
    const thread = new Thread({ id: 'thread-1', accountId: TEST_ACCOUNT_ID });
    const received = new Message({ id: 'received', threadId: 'thread-1', draft: false });
    const unsentReply = new Message({ id: 'unsent-reply', threadId: 'thread-1', draft: true });
    spyOn(DatabaseStore, 'find').andReturn(Promise.resolve(thread));
    spyOn(DatabaseStore, 'run').andReturn(Promise.resolve([unsentReply, received]));

    const resolved = await DraftStore._modelifyContext({ threadId: 'thread-1' });
    expect(resolved.thread).toBe(thread);
    expect(resolved.message).toBe(received);
  });
});
