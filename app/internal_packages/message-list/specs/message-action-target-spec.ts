import { fixedMessageActionTarget } from '../lib/message-action-target-store';

function message(id: string, threadId = 'thread-a', overrides: Record<string, unknown> = {}) {
  return {
    id,
    threadId,
    accountId: 'account-a',
    draft: false,
    isHidden: () => false,
    ...overrides,
  } as any;
}

describe('Fixed message action target', function () {
  const thread = { id: 'thread-a', accountId: 'account-a' } as any;

  it('uses the explicitly selected historical message instead of the latest message', function () {
    const first = message('message-a');
    const latest = message('message-b');
    expect(fixedMessageActionTarget([first, latest], thread, {}, 'message-a')).toBe(first);
    expect(fixedMessageActionTarget([first, latest], thread, {}, null)).toBe(latest);
  });

  it('uses the exact Message represented by a virtual row and rejects another Message', function () {
    const selected = message('message-a');
    const other = message('message-b');
    const row = {
      id: 'synthetic-row-id',
      accountId: 'account-a',
      virtualMessageId: 'message-a',
      virtualThreadId: 'thread-a',
      virtualFolderId: 'folder-a',
    } as any;
    const perspective = {
      accountIds: ['account-a'],
      virtualFolderId: 'folder-a',
      virtualMessageIds: ['message-a'],
    };

    expect(fixedMessageActionTarget([selected, other], row, perspective, null)).toBe(selected);
    expect(fixedMessageActionTarget([selected, other], row, perspective, 'message-b')).toBe(null);
    expect(fixedMessageActionTarget([selected], row, perspective, 'missing-message')).toBe(null);
  });

  it('requires an explicit single Message in full virtual conversation view and rejects drafts or another account', function () {
    const older = message('message-a');
    const latest = message('message-b');
    const conversation = { id: 'thread-a', accountId: 'account-a' } as any;
    const perspective = {
      virtualFolderId: 'folder-a',
      virtualThreadView: true,
      virtualThreadId: 'thread-a',
      accountIds: ['account-a'],
    };

    expect(fixedMessageActionTarget([older, latest], conversation, perspective, null)).toBe(null);
    expect(fixedMessageActionTarget([older, latest], conversation, perspective, 'message-a')).toBe(
      older
    );
    expect(
      fixedMessageActionTarget(
        [message('message-a', 'thread-a', { draft: true })],
        conversation,
        perspective,
        'message-a'
      )
    ).toBe(null);
    expect(
      fixedMessageActionTarget(
        [message('message-a', 'thread-a', { accountId: 'other-account' })],
        conversation,
        perspective,
        'message-a'
      )
    ).toBe(null);
  });
});
