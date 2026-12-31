import {
  attachDateGroupMetadata,
  counterpartIsInternal,
  dateGroupFor,
  mailDirectionFromAddresses,
} from '../src/thread-list-ui-utils';
import { deriveMuseSyncStatus } from '../src/sync-status-utils';

describe('Muse thread list presentation metadata', () => {
  const today = new Date(2026, 11, 23, 12);

  it('groups local dates into mutually exclusive today, yesterday, this week and earlier buckets', () => {
    expect(dateGroupFor(new Date(2026, 11, 23, 1), today)).toBe('今天');
    expect(dateGroupFor(new Date(2026, 11, 22, 23), today)).toBe('昨天');
    expect(dateGroupFor(new Date(2026, 11, 21, 9), today)).toBe('本周');
    expect(dateGroupFor(new Date(2026, 11, 13, 9), today)).toBe('更早');
  });

  it('adds non-selectable group metadata without adding or reordering message rows', () => {
    const rows = [
      { id: 'a', date: new Date(2026, 11, 23, 9) },
      { id: 'b', date: new Date(2026, 11, 23, 8) },
      { id: 'c', date: new Date(2026, 11, 22, 8) },
    ];
    const result = attachDateGroupMetadata(rows, (row) => row.date, today);
    expect(result.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(result.map((row) => row.museStartsTimeGroup)).toEqual([true, false, true]);
    expect(result.map((row) => row.museTimeGroup)).toEqual(['今天', '今天', '昨天']);
  });

  it('uses local sender and recipient identities for direction, and leaves protocol conflicts unknown', () => {
    const account = {
      emailAddress: 'test-user@cdtech.example',
      aliases: ['Rahm Sales <sales@cdtech.example>'],
    };
    const incoming = {
      from: [{ email: 'buyer@customer.example' }],
      to: [{ email: 'sales@cdtech.example' }],
    };
    const outgoing = {
      from: [{ email: 'sales@cdtech.example' }],
      to: [{ email: 'buyer@customer.example' }],
    };
    expect(mailDirectionFromAddresses(incoming, account, 'in')).toBe('in');
    expect(mailDirectionFromAddresses(outgoing, account, 'out')).toBe('out');
    expect(mailDirectionFromAddresses(outgoing, account, 'in')).toBe('unknown');
    expect(
      mailDirectionFromAddresses({ from: [{ email: 'buyer@customer.example' }] }, account)
    ).toBe('unknown');
  });

  it('marks a message internal only when its counterpart shares an account identity domain', () => {
    const account = { emailAddress: 'test-user@cdtech.example', aliases: [] };
    expect(
      counterpartIsInternal('in', { from: [{ email: 'colleague@cdtech.example' }] }, account)
    ).toBe(true);
    expect(
      counterpartIsInternal('in', { from: [{ email: 'buyer@customer.example' }] }, account)
    ).toBe(false);
    expect(
      counterpartIsInternal('unknown', { from: [{ email: 'colleague@cdtech.example' }] }, account)
    ).toBe(false);
    expect(
      counterpartIsInternal(
        'out',
        {
          to: [{ email: 'buyer@customer.example' }],
          cc: [{ email: 'colleague@cdtech.example' }],
        },
        account
      )
    ).toBe(false);
    expect(
      counterpartIsInternal('out', { to: [{ email: 'colleague@cdtech.example' }], cc: [] }, account)
    ).toBe(true);
  });
});

describe('Muse sync status', () => {
  const folders = {
    a: { INBOX: { busy: false, scanProgress: 1, bodyProgress: 1 } },
    b: { INBOX: { busy: false, scanProgress: 0.5, bodyProgress: 1 } },
  };

  it('distinguishes normal, active, completed, offline and account-error states', () => {
    const account = [{ id: 'a', syncState: 'ok' }];
    expect(deriveMuseSyncStatus(account, new Set(), {}, new Set()).kind).toBe('normal');
    expect(
      deriveMuseSyncStatus(account, new Set(), { a: { INBOX: { busy: true } } }, new Set()).kind
    ).toBe('syncing');
    expect(deriveMuseSyncStatus(account, new Set(), { a: folders.a }, new Set()).kind).toBe(
      'complete'
    );
    expect(deriveMuseSyncStatus(account, new Set(['a']), {}, new Set()).kind).toBe('offline');
    expect(
      deriveMuseSyncStatus([{ id: 'a', syncState: 'sync_error' }], new Set(), {}, new Set()).kind
    ).toBe('failed');
  });

  it('reports partial account failures separately and labels an explicit retry', () => {
    const accounts = [
      { id: 'a', syncState: 'ok' },
      { id: 'b', syncState: 'sync_error' },
    ];
    expect(deriveMuseSyncStatus(accounts, new Set(), folders, new Set()).kind).toBe(
      'partial-error'
    );
    expect(deriveMuseSyncStatus(accounts, new Set(), folders, new Set(['b'])).kind).toBe(
      'retrying'
    );
    expect(
      deriveMuseSyncStatus(
        [
          { id: 'a', syncState: 'ok' },
          { id: 'b', syncState: 'ok' },
        ],
        new Set(['b']),
        folders,
        new Set()
      ).kind
    ).toBe('partial-offline');
  });
});
