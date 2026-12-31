import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  adaptProtocolV1Snapshot,
  loadProtocolV1Snapshot,
  matchProtocolV1MailLinks,
  protocolV1FolderMountFromImapPath,
  protocolV1SnapshotDecision,
  resolveProtocolV1DirectoryAlias,
} from '../lib/muse-protocol-v1';
import { resolveMuseMessages } from '../lib/muse-virtual-directory-model';
import { imapUtf7 } from '../../../src/utils/imap-utf7';

function fixturePath(...parts: string[]) {
  return path.join(
    AppEnv.getLoadSettings().resourcePath,
    'internal_packages',
    'account-sidebar',
    'fixtures',
    'protocol-v1',
    ...parts
  );
}

function syntheticLocalMessages() {
  const local = JSON.parse(fs.readFileSync(fixturePath('local.json'), 'utf8'));
  const byId = new Map<string, any>();
  for (const item of local.messages) {
    if (!byId.has(item.id)) {
      byId.set(item.id, {
        id: item.id,
        accountId: item.account === 'other' ? 'local-other-account' : 'local-demo-account',
        headerMessageId: item.headerMessageId,
        from: [item.sender],
        subject: item.subject,
        date: item.date,
        dateEstimated: false,
      });
    }
  }
  return [...byId.values()];
}

function visibleNodeCount(nodes: any[]): number {
  return nodes.reduce((total, node) => total + 1 + visibleNodeCount(node.children || []), 0);
}

describe('Muse protocol v1 local snapshot adapter', () => {
  it('loads the synthetic five-file snapshot and matches only unique single messages', () => {
    const snapshot = loadProtocolV1Snapshot(fixturePath());
    const messages = syntheticLocalMessages();
    const matches = matchProtocolV1MailLinks(snapshot, messages, 'demo', 'local-demo-account');
    const exact = matches.filter((match) => match.status === 'exact');
    const candidates = matches.filter((match) => match.status === 'candidate');

    expect(snapshot.customers).toHaveLength(2);
    expect(snapshot.projects).toHaveLength(3);
    expect(snapshot.directories).toHaveLength(11);
    expect(matches).toHaveLength(6);
    expect(exact).toHaveLength(5);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].local_message_id).toBeUndefined();

    const adapted = adaptProtocolV1Snapshot(snapshot, matches, 'local-demo-account', [
      { id: 'folder-inbox', accountId: 'local-demo-account', path: 'INBOX', role: 'inbox' },
      { id: 'folder-alpha', accountId: 'local-demo-account', path: 'INBOX.Alpha' },
      { id: 'folder-archive', accountId: 'local-demo-account', path: 'Archive', role: 'archive' },
      { id: 'folder-sent', accountId: 'local-demo-account', path: 'Sent', role: 'sent' },
    ]);
    expect(visibleNodeCount(adapted.data.virtualRoots)).toBe(10);
    expect(adapted.pendingMountIds).toEqual([]);
    expect(adapted.data.virtualRoots.some((root) => root.id === 'dir_cust_alpha')).toBe(false);

    const projectDirectory = adapted.data.virtualRoots.find(
      (root) => root.id === 'dir_proj_alpha_7inch'
    );
    expect(
      resolveMuseMessages(projectDirectory.museMailIds, adapted.data.mailMappings).messageIds.sort()
    ).toEqual(['L1', 'L2']);
    expect(adapted.data.mailMappings.some((mapping) => mapping.localMessageId === 'L7')).toBe(
      false
    );
    expect(adapted.data.mailMappings.some((mapping) => mapping.localMessageId === 'L8')).toBe(
      false
    );
    expect(adapted.data.mailMappings.some((mapping) => mapping.localMessageId === 'L6')).toBe(
      false
    );
  });

  it('matches full Unicode paths against raw and decoded IMAP modified UTF-7 paths', () => {
    const paths = ['INBOX.English Sales', 'INBOX.O005-内部邮件沟通', 'INBOX.R&D - 样品/面板'];

    for (const mountPath of paths) {
      const snapshot = loadProtocolV1Snapshot(fixturePath());
      const root = snapshot.directories.find((directory) => directory.parent_id === null);
      root.mount = { path: mountPath };
      const encodedPath = imapUtf7.encode(mountPath);
      const adapted = adaptProtocolV1Snapshot(snapshot, [], 'local-demo-account', [
        {
          id: `folder-${encodeURIComponent(mountPath)}`,
          accountId: 'local-demo-account',
          path: encodedPath,
          decodedPath: imapUtf7.decode(encodedPath),
        },
      ]);

      expect(adapted.pendingMountIds).not.toContain(root.dir_id);
    }
  });

  it('keeps decoded-path errors and ambiguous folder matches pending', () => {
    const snapshot = loadProtocolV1Snapshot(fixturePath());
    const root = snapshot.directories.find((directory) => directory.parent_id === null);
    root.mount = { path: 'INBOX.客户目录' };

    const decodeError = adaptProtocolV1Snapshot(snapshot, [], 'local-demo-account', [
      {
        id: 'folder-decode-error',
        accountId: 'local-demo-account',
        path: 'INBOX.客户目录',
        pathDecodeError: true,
      },
    ]);
    expect(decodeError.pendingMountIds).toContain(root.dir_id);

    const ambiguous = adaptProtocolV1Snapshot(snapshot, [], 'local-demo-account', [
      {
        id: 'folder-raw-match',
        accountId: 'local-demo-account',
        path: 'INBOX.客户目录',
        decodedPath: 'INBOX.客户目录',
      },
      {
        id: 'folder-decoded-match',
        accountId: 'local-demo-account',
        path: 'INBOX.&U9rH2A-',
        decodedPath: 'INBOX.客户目录',
      },
    ]);
    expect(ambiguous.pendingMountIds).toContain(root.dir_id);
  });

  it('marks a folder pending when the UTF-7 decoder throws', () => {
    const folder = protocolV1FolderMountFromImapPath(
      {
        id: 'folder-decode-error',
        accountId: 'local-demo-account',
        path: 'INBOX.&broken-',
      },
      () => {
        throw new Error('invalid modified UTF-7');
      }
    );
    const snapshot = loadProtocolV1Snapshot(fixturePath());
    const root = snapshot.directories.find((directory) => directory.parent_id === null);
    root.mount = { path: 'INBOX.&broken-' };
    const adapted = adaptProtocolV1Snapshot(snapshot, [], 'local-demo-account', [folder]);

    expect(folder.pathDecodeError).toBe(true);
    expect(adapted.pendingMountIds).toContain(root.dir_id);
  });

  it('does not match across accounts, threads, ambiguous IDs, or conflicting senders', () => {
    const snapshot = loadProtocolV1Snapshot(fixturePath());
    const messages = syntheticLocalMessages();
    const otherAccountOnly = messages.filter(
      (message) => message.accountId === 'local-other-account'
    );
    expect(
      matchProtocolV1MailLinks(snapshot, otherAccountOnly, 'demo', 'local-demo-account').filter(
        (match) => match.status === 'exact'
      )
    ).toHaveLength(0);

    const duplicateId = {
      ...messages[0],
      id: 'different-local-id',
      accountId: 'local-demo-account',
    };
    const ambiguous = matchProtocolV1MailLinks(
      snapshot,
      [...messages, duplicateId],
      'demo',
      'local-demo-account'
    );
    expect(
      ambiguous.find((match) => match.mail_key === snapshot.mail_links[0].mail_key).status
    ).toBe('ambiguous');

    const conflictMessages = messages.map((message) => ({ ...message }));
    conflictMessages[0].from = ['different@example.invalid'];
    const conflict = matchProtocolV1MailLinks(
      snapshot,
      conflictMessages,
      'demo',
      'local-demo-account'
    );
    expect(
      conflict.find((match) => match.mail_key === snapshot.mail_links[0].mail_key).status
    ).toBe('conflict');
  });

  it('keeps a weak candidate out of exact mappings when an exact message already owns it', () => {
    const snapshot = loadProtocolV1Snapshot(fixturePath());
    const strong = snapshot.mail_links.find((link) => link.message_id_hash);
    const candidate = {
      ...snapshot.mail_links.find((link) => !link.message_id_hash),
      mail_key: 'mk_weak_competitor',
      message_id_hash: null,
      from_hash: strong.from_hash,
      subject_hash: strong.subject_hash,
      date_utc: strong.date_utc,
      date_estimated: false,
    };
    const withWeakCompetitor = {
      ...snapshot,
      mail_links: [...snapshot.mail_links, candidate],
    };
    const matches = matchProtocolV1MailLinks(
      withWeakCompetitor,
      syntheticLocalMessages(),
      'demo',
      'local-demo-account'
    );
    expect(matches.find((match) => match.mail_key === 'mk_weak_competitor').status).toBe(
      'ambiguous'
    );
    expect(
      matches.find((match) => match.mail_key === 'mk_weak_competitor').local_message_id
    ).toBeUndefined();
  });

  it('keeps missing mounts pending and retries after the folder list changes', () => {
    const snapshot = loadProtocolV1Snapshot(fixturePath());
    const before = adaptProtocolV1Snapshot(snapshot, [], 'local-demo-account', [
      { id: 'inbox-id', accountId: 'local-demo-account', path: 'INBOX', role: 'inbox' },
    ]);
    expect(before.pendingMountIds).toContain('dir_cust_alpha');
    const after = adaptProtocolV1Snapshot(snapshot, [], 'local-demo-account', [
      { id: 'inbox-id', accountId: 'local-demo-account', path: 'INBOX', role: 'inbox' },
      { id: 'alpha-id', accountId: 'local-demo-account', path: 'INBOX.Alpha' },
      { id: 'archive-id', accountId: 'local-demo-account', path: 'Archive', role: 'archive' },
    ]);
    expect(after.pendingMountIds).not.toContain('dir_cust_alpha');
  });

  it('rejects changed bytes and rejects older or same-revision different snapshots', () => {
    const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-protocol-v1-'));
    try {
      for (const filename of fs.readdirSync(fixturePath())) {
        fs.copyFileSync(fixturePath(filename), path.join(tempDirectory, filename));
      }
      fs.appendFileSync(path.join(tempDirectory, 'mail_links.json'), '\n');
      expect(() => loadProtocolV1Snapshot(tempDirectory)).toThrow(
        'Muse protocol v1: integrity check failed for mail_links.json.'
      );

      const accepted = loadProtocolV1Snapshot(fixturePath());
      const older = {
        ...accepted,
        manifest: { ...accepted.manifest, revision: accepted.manifest.revision - 1 },
      };
      const differentAtSameRevision = {
        ...accepted,
        snapshotDigest: 'different-content',
      };
      expect(protocolV1SnapshotDecision(accepted, older)).toBe('reject-older');
      expect(protocolV1SnapshotDecision(accepted, differentAtSameRevision)).toBe(
        'reject-same-revision-different-content'
      );
      expect(protocolV1SnapshotDecision(accepted, accepted)).toBe('same');
      const aliased = {
        ...accepted,
        dir_aliases: [{ from_dir_id: 'dir_old_name', to_dir_id: 'dir_proj_alpha_7inch' }],
      };
      expect(resolveProtocolV1DirectoryAlias(aliased, 'dir_old_name')).toBe('dir_proj_alpha_7inch');
    } finally {
      fs.rmSync(tempDirectory, { recursive: true, force: true });
    }
  });
});
