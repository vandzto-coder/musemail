import assert from 'node:assert/strict';
import test from 'node:test';
import * as filter from '../app/src/virtual-message-filter.ts';

test('virtual action target is the one visible Message and the actual native thread', () => {
  const row = {
    id: 'synthetic-row',
    virtualMessageId: 'msg-exact',
    virtualThreadId: 'thread-native',
    virtualFolderId: 'dir-project',
  };
  const message = { id: 'msg-exact', accountId: 'acct', threadId: 'thread-native' };
  const perspective = {
    accountIds: ['acct'],
    virtualFolderId: 'dir-project',
    virtualMessageIds: ['msg-exact', 'msg-other'],
  };
  assert.deepEqual(filter.resolveVirtualMessageActionTarget(row, message, perspective), {
    accountId: 'acct',
    messageId: 'msg-exact',
    threadId: 'thread-native',
  });
  assert.notEqual(
    filter.resolveVirtualMessageActionTarget(row, message, perspective).threadId,
    row.id
  );
});

test('virtual action target refuses a sibling, wrong account, wrong directory, draft or hidden mail', () => {
  const row = {
    id: 'synthetic-row',
    virtualMessageId: 'msg-exact',
    virtualThreadId: 'thread-native',
    virtualFolderId: 'dir-project',
  };
  const perspective = {
    accountIds: ['acct'],
    virtualFolderId: 'dir-project',
    virtualMessageIds: ['msg-exact'],
  };
  const base = { id: 'msg-exact', accountId: 'acct', threadId: 'thread-native' };
  for (const message of [
    { ...base, id: 'sibling' },
    { ...base, accountId: 'other' },
    { ...base, draft: true },
    { ...base, isHidden: () => true },
    { ...base, threadId: 'different-thread' },
  ]) {
    assert.equal(filter.resolveVirtualMessageActionTarget(row, message, perspective), null);
  }
  assert.equal(
    filter.resolveVirtualMessageActionTarget(row, base, {
      ...perspective,
      virtualFolderId: 'other',
    }),
    null
  );
});

test('virtual message views block thread mutations and select exact Message queries', () => {
  const perspective = { virtualFolderId: 'dir-project', virtualMessageIds: ['msg-exact'] };
  assert.equal(filter.threadOperationAllowed(perspective), false);
  assert.equal(filter.threadOperationAllowed({ accountIds: ['acct'] }), true);
  assert.deepEqual(filter.messageQuerySelector({ virtualMessageId: 'msg-exact' }), {
    id: 'msg-exact',
  });
  assert.deepEqual(filter.messageQuerySelector({ id: 'thread-native' }), {
    threadId: 'thread-native',
  });
});

test('all incoming includes unmatched valid placements, deduplicates copies and excludes outbound mail', () => {
  const categories = [
    { id: 'inbox', role: 'inbox' },
    { id: 'sent', role: 'sent' },
    { id: 'customer-folder', role: null },
    { id: 'trash', role: 'trash' },
    { id: 'spam', role: 'spam' },
    { id: 'drafts', role: 'drafts' },
  ];
  const messages = [
    { id: 'inbox-copy', accountId: 'acct', folders: { inbox: 1 } },
    { id: 'cross-folder-copy', accountId: 'acct', folders: { inbox: 1, sent: 1 } },
    { id: 'custom-only', accountId: 'acct', folders: { 'customer-folder': 1 } },
    { id: 'outgoing', accountId: 'acct', folders: { inbox: 1 } },
    { id: 'trash-only', accountId: 'acct', folders: { trash: 1 } },
    { id: 'spam-only', accountId: 'acct', folders: { spam: 1 } },
    { id: 'draft', accountId: 'acct', folders: { inbox: 1 }, draft: true },
    { id: 'wrong-account', accountId: 'other', folders: { inbox: 1 } },
    { id: 'missing-placement', accountId: 'acct', folders: {} },
  ];
  assert.deepEqual(
    filter.incomingLocalMessageIds(messages, 'acct', categories, new Set(['outgoing'])).sort(),
    ['cross-folder-copy', 'custom-only', 'inbox-copy']
  );
});

test('composer reference resolves only a unique original Message header', () => {
  const source = { id: 'msg-source', headerMessageId: '<source@example.invalid>' };
  assert.equal(filter.uniqueMessageByHeaderId([source], '<source@example.invalid>'), source);
  assert.equal(
    filter.uniqueMessageByHeaderId(
      [source, { id: 'msg-duplicate', headerMessageId: '<source@example.invalid>' }],
      '<source@example.invalid>'
    ),
    null
  );
});
