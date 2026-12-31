import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { imapUtf7 } from '../../../src/utils/imap-utf7';

import {
  MuseMailMapping,
  MuseVirtualDirectory,
  MuseVirtualDirectoryData,
} from './muse-virtual-directory-model';

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const SNAPSHOT_FILES = ['directories.json', 'customers.json', 'projects.json', 'mail_links.json'];
const MOUNT_ROLES = new Set(['inbox', 'sent', 'drafts', 'archive']);

export type ProtocolV1MatchStatus = 'exact' | 'conflict' | 'ambiguous' | 'candidate' | 'unmatched';

export interface ProtocolV1Manifest {
  version: number;
  revision: number;
  mailbox_key: string;
  updated_at: string;
  fingerprint_algo: string;
  counts: { customers: number; projects: number; directories: number; mails: number };
  files: Record<string, { bytes: number; sha256: string }>;
}

export interface ProtocolV1MailLink {
  mail_key: string;
  message_id_hash: string | null;
  from_hash: string | null;
  subject_hash: string | null;
  date_utc: string | null;
  date_estimated: boolean;
  direction: 'in' | 'out' | 'unknown';
  dir_ids: string[];
  primary_dir_id: string;
  customer_ids: string[];
  project_ids: string[];
  derived_from?: string | null;
  thread_key?: string | null;
  seen_via?: string[];
  summary?: string | null;
  todo?: string | null;
  deadline?: string | null;
  urgent?: boolean;
}

export interface ProtocolV1Directory {
  dir_id: string;
  parent_id: string | null;
  name: string;
  kind: string;
  order: number;
  customer_id: string | null;
  project_id: string | null;
  mount?: { role?: string; path?: string };
  render?: 'node' | 'anchor';
}

export interface ProtocolV1Snapshot {
  manifest: ProtocolV1Manifest;
  directories: ProtocolV1Directory[];
  dir_aliases: { from_dir_id: string; to_dir_id: string; merged_at?: string }[];
  tombstones: { dir_id: string; deleted_at?: string; reason?: string }[];
  customers: any[];
  projects: any[];
  mail_links: ProtocolV1MailLink[];
  mail_aliases: { from_mail_key: string; to_mail_key: string }[];
  manifestDigest: string;
  snapshotDigest: string;
}

export interface LocalMessageIdentity {
  id: string;
  accountId: string;
  headerMessageId?: string | null;
  from?: { email?: string }[] | string[];
  subject?: string | null;
  date?: Date | number | null;
  /** Unknown local Date-header provenance must be treated as estimated. */
  dateEstimated?: boolean;
  draft?: boolean;
  deletedStub?: boolean;
}

export interface ProtocolV1Match {
  mail_key: string;
  status: ProtocolV1MatchStatus;
  local_message_id?: string;
}

export interface ProtocolV1FolderMount {
  id: string;
  accountId: string;
  path: string;
  decodedPath?: string;
  pathDecodeError?: boolean;
  role?: string | null;
}

/** Preserve the IMAP path and decode a second full-path key for snapshot matching. */
export function protocolV1FolderMountFromImapPath(
  folder: { id: string; accountId: string; path: string; role?: string },
  decodePath: (value: string) => string = imapUtf7.decode
): ProtocolV1FolderMount {
  try {
    return {
      id: folder.id,
      accountId: folder.accountId,
      path: folder.path,
      decodedPath: decodePath(folder.path),
      role: folder.role,
    };
  } catch {
    return {
      id: folder.id,
      accountId: folder.accountId,
      path: folder.path,
      pathDecodeError: true,
      role: folder.role,
    };
  }
}

export interface ProtocolV1AdaptedData {
  data: MuseVirtualDirectoryData;
  pendingMountIds: string[];
}

function fail(message: string): never {
  throw new Error(`Muse protocol v1: ${message}`);
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_PATTERN.test(value);
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function parseJsonBuffer(buffer: Buffer, filename: string) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    fail(`${filename} must be UTF-8 without BOM.`);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
  } catch (error) {
    fail(`${filename} is not valid UTF-8 JSON: ${error}`);
  }
}

function exactKeys(value: any, keys: string[], label: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail(`${label} must be an object.`);
  const actual = Object.keys(value).sort();
  if (
    actual.length !== keys.length ||
    actual.some((key, index) => key !== [...keys].sort()[index])
  ) {
    fail(`${label} has unexpected fields.`);
  }
}

function uniqueById<T>(items: T[], key: keyof T, label: string) {
  const out = new Map<string, T>();
  if (!Array.isArray(items)) fail(`${label} must be an array.`);
  for (const item of items) {
    const value = item && (item as any)[key];
    if (!isId(value) || out.has(value))
      fail(`${label} has an invalid or duplicate ${String(key)}.`);
    out.set(value, item);
  }
  return out;
}

function validateSnapshot(
  snapshot: Omit<ProtocolV1Snapshot, 'snapshotDigest'> & { snapshotDigest: string }
): ProtocolV1Snapshot {
  const { manifest } = snapshot;
  if (
    manifest.version !== 1 ||
    manifest.fingerprint_algo !== 'headers-v1' ||
    !isId(manifest.mailbox_key) ||
    !Number.isSafeInteger(manifest.revision) ||
    manifest.revision <= 0 ||
    !isTimestamp(manifest.updated_at)
  ) {
    fail('manifest identity, revision, timestamp, or fingerprint algorithm is invalid.');
  }

  const directoryMap = uniqueById(snapshot.directories, 'dir_id', 'directories');
  const customerMap = uniqueById(snapshot.customers, 'customer_id', 'customers');
  const projectMap = uniqueById(snapshot.projects, 'project_id', 'projects');
  const mailMap = uniqueById(snapshot.mail_links, 'mail_key', 'mail_links');
  if (!Array.isArray(snapshot.dir_aliases) || !Array.isArray(snapshot.tombstones)) {
    fail('directory alias and tombstone collections must be arrays.');
  }
  if (!Array.isArray(snapshot.mail_aliases)) fail('mail_aliases must be an array.');

  const counts = {
    customers: customerMap.size,
    projects: projectMap.size,
    directories: directoryMap.size,
    mails: mailMap.size,
  };
  exactKeys(manifest.counts, Object.keys(counts), 'manifest.counts');
  for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
    if (manifest.counts[key] !== counts[key]) fail(`manifest count mismatch for ${key}.`);
  }

  for (const customer of snapshot.customers) {
    if (typeof customer.name !== 'string' || customer.name.trim().length === 0) {
      fail(`customer ${customer.customer_id} has no name.`);
    }
    if (customer.contacts != null && !Array.isArray(customer.contacts)) {
      fail(`customer ${customer.customer_id} has invalid contacts.`);
    }
    if (customer.last_contact_at != null && !isTimestamp(customer.last_contact_at)) {
      fail(`customer ${customer.customer_id} has an invalid last_contact_at.`);
    }
  }
  for (const project of snapshot.projects) {
    if (
      typeof project.title !== 'string' ||
      project.title.trim().length === 0 ||
      !customerMap.has(project.customer_id)
    ) {
      fail(`project ${project.project_id} has an invalid title or customer_id.`);
    }
  }

  for (const directory of snapshot.directories) {
    if (
      !isId(directory.dir_id) ||
      typeof directory.name !== 'string' ||
      directory.name.trim().length === 0 ||
      typeof directory.kind !== 'string' ||
      !Number.isSafeInteger(directory.order)
    ) {
      fail(`directory ${directory.dir_id} has invalid identity or order fields.`);
    }
    if (directory.customer_id != null && !customerMap.has(directory.customer_id)) {
      fail(`directory ${directory.dir_id} references an unknown customer.`);
    }
    if (directory.project_id != null && !projectMap.has(directory.project_id)) {
      fail(`directory ${directory.dir_id} references an unknown project.`);
    }
    if (directory.parent_id == null) {
      if (!directory.mount || !['node', 'anchor'].includes(directory.render)) {
        fail(`root directory ${directory.dir_id} must have a mount and render mode.`);
      }
      const mountKeys = Object.keys(directory.mount);
      if (mountKeys.length !== 1)
        fail(`root directory ${directory.dir_id} must have one mount locator.`);
      if (directory.mount.role != null) {
        if (mountKeys[0] !== 'role' || !MOUNT_ROLES.has(directory.mount.role)) {
          fail(`root directory ${directory.dir_id} has an unsupported role mount.`);
        }
      } else if (
        mountKeys[0] !== 'path' ||
        typeof directory.mount.path !== 'string' ||
        !directory.mount.path.trim()
      ) {
        fail(`root directory ${directory.dir_id} has an invalid path mount.`);
      }
    } else if (
      !directoryMap.has(directory.parent_id) ||
      directory.mount != null ||
      directory.render != null
    ) {
      fail(`directory ${directory.dir_id} has a missing parent or an illegal child mount.`);
    }
  }
  for (const directory of snapshot.directories) {
    const seen = new Set<string>();
    let current = directory;
    while (current.parent_id != null) {
      if (seen.has(current.dir_id)) fail(`directory cycle found at ${current.dir_id}.`);
      seen.add(current.dir_id);
      current = directoryMap.get(current.parent_id) as ProtocolV1Directory;
      if (!current) fail(`directory ${directory.dir_id} has an orphan parent.`);
    }
  }

  const tombstoneMap = uniqueById(snapshot.tombstones, 'dir_id', 'tombstones');
  const dirAliasMap = uniqueById(snapshot.dir_aliases, 'from_dir_id', 'dir_aliases');
  for (const [source, alias] of dirAliasMap) {
    if (
      directoryMap.has(source) ||
      tombstoneMap.has(source) ||
      !directoryMap.has(alias.to_dir_id)
    ) {
      fail(`directory alias ${source} does not point directly to an active directory.`);
    }
    if (alias.merged_at != null && !isTimestamp(alias.merged_at))
      fail(`directory alias ${source} has invalid merged_at.`);
  }
  for (const [id, tombstone] of tombstoneMap) {
    if (directoryMap.has(id)) fail(`tombstone ${id} is still active.`);
    if (tombstone.deleted_at != null && !isTimestamp(tombstone.deleted_at))
      fail(`tombstone ${id} has invalid deleted_at.`);
  }

  for (const link of snapshot.mail_links) {
    if (
      !Array.isArray(link.dir_ids) ||
      link.dir_ids.length === 0 ||
      new Set(link.dir_ids).size !== link.dir_ids.length ||
      !link.dir_ids.includes(link.primary_dir_id) ||
      !Array.isArray(link.customer_ids) ||
      !Array.isArray(link.project_ids) ||
      typeof link.date_estimated !== 'boolean' ||
      !['in', 'out', 'unknown'].includes(link.direction)
    ) {
      fail(`mail link ${link.mail_key} has invalid required fields.`);
    }
    for (const id of link.dir_ids) {
      if (!directoryMap.has(id) || directoryMap.get(id)?.render === 'anchor') {
        fail(`mail link ${link.mail_key} references an unknown directory or anchor.`);
      }
    }
    for (const id of link.customer_ids)
      if (!customerMap.has(id)) fail(`mail link ${link.mail_key} references an unknown customer.`);
    for (const id of link.project_ids)
      if (!projectMap.has(id)) fail(`mail link ${link.mail_key} references an unknown project.`);
    for (const field of ['message_id_hash', 'from_hash', 'subject_hash'] as const) {
      if (link[field] != null && !isHash(link[field]))
        fail(`mail link ${link.mail_key} has an invalid ${field}.`);
    }
    if (link.date_utc != null && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(link.date_utc)) {
      fail(`mail link ${link.mail_key} has an invalid date_utc.`);
    }
    if (link.date_utc != null && !Number.isFinite(Date.parse(link.date_utc)))
      fail(`mail link ${link.mail_key} has an invalid date_utc.`);
    if (
      link.derived_from != null &&
      (link.derived_from === link.mail_key || !mailMap.has(link.derived_from))
    ) {
      fail(`mail link ${link.mail_key} has an invalid derived_from.`);
    }
  }
  const mailAliasMap = uniqueById(snapshot.mail_aliases, 'from_mail_key', 'mail_aliases');
  for (const [source, alias] of mailAliasMap) {
    if (mailMap.has(source) || !mailMap.has(alias.to_mail_key))
      fail(`mail alias ${source} does not point to an active mail key.`);
  }

  return snapshot as ProtocolV1Snapshot;
}

export function loadProtocolV1Snapshot(directory: string): ProtocolV1Snapshot {
  const rawFiles: Record<string, Buffer> = {};
  for (const filename of ['manifest.json', ...SNAPSHOT_FILES]) {
    rawFiles[filename] = fs.readFileSync(path.join(directory, filename));
  }
  return loadProtocolV1SnapshotFromBuffers(rawFiles);
}

export function loadProtocolV1SnapshotFromBuffers(
  rawFiles: Record<string, Buffer>
): ProtocolV1Snapshot {
  const manifestBuffer = rawFiles['manifest.json'];
  if (!Buffer.isBuffer(manifestBuffer)) fail('manifest.json is missing.');
  const manifest = parseJsonBuffer(manifestBuffer, 'manifest.json') as ProtocolV1Manifest;
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    fail('manifest.files is invalid.');
  }
  const manifestFiles = Object.keys(manifest.files).sort();
  if (
    manifestFiles.length !== SNAPSHOT_FILES.length ||
    SNAPSHOT_FILES.slice()
      .sort()
      .some((name, index) => name !== manifestFiles[index])
  ) {
    fail('manifest.files must list exactly the other four snapshot files.');
  }

  const parsed: any = {};
  const digest = crypto.createHash('sha256');
  const manifestDigest = crypto.createHash('sha256').update(manifestBuffer).digest('hex');
  digest.update('manifest.json\0');
  digest.update(manifestBuffer);
  for (const filename of SNAPSHOT_FILES.slice().sort()) {
    const buffer = rawFiles[filename];
    if (!Buffer.isBuffer(buffer)) fail(`${filename} is missing.`);
    const metadata = manifest.files[filename];
    if (
      !metadata ||
      !Number.isSafeInteger(metadata.bytes) ||
      metadata.bytes !== buffer.byteLength ||
      !isHash(metadata.sha256) ||
      crypto.createHash('sha256').update(buffer).digest('hex') !== metadata.sha256
    ) {
      fail(`integrity check failed for ${filename}.`);
    }
    digest.update(`${filename}\0`);
    digest.update(buffer);
    parsed[filename] = parseJsonBuffer(buffer, filename);
  }

  const directories = parsed['directories.json'];
  const customers = parsed['customers.json'];
  const projects = parsed['projects.json'];
  const links = parsed['mail_links.json'];
  const arrays = [
    directories?.directories,
    directories?.dir_aliases,
    directories?.tombstones,
    customers?.customers,
    projects?.projects,
    links?.mail_links,
    links?.mail_aliases,
  ];
  if (!arrays.every(Array.isArray)) fail('one or more snapshot collections are missing.');
  return validateSnapshot({
    manifest,
    directories: directories.directories,
    dir_aliases: directories.dir_aliases,
    tombstones: directories.tombstones,
    customers: customers.customers,
    projects: projects.projects,
    mail_links: links.mail_links,
    mail_aliases: links.mail_aliases,
    manifestDigest,
    snapshotDigest: digest.digest('hex'),
  });
}

const asciiLower = (value: string) =>
  value.replace(/[A-Z]/g, (character) => character.toLowerCase());

export function headersV1MessageIdHash(raw: string | null | undefined) {
  let value = (raw || '').trim();
  if (value === '' || value === 'no-header-message-id' || /^deleted-/i.test(value)) return null;
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1);
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(value)) return null;
  const at = value.indexOf('@');
  const normalized = `${value.slice(0, at)}@${asciiLower(value.slice(at + 1))}`;
  return crypto.createHash('sha256').update(Buffer.from(normalized, 'utf8')).digest('hex');
}

function headersV1Hash(value: string) {
  return crypto.createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex');
}

function normalizedAddress(from: LocalMessageIdentity['from']) {
  if (!Array.isArray(from) || from.length !== 1) return null;
  const first: any = from[0];
  const raw = typeof first === 'string' ? first : first?.email;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  return asciiLower(raw.trim().normalize('NFC'));
}

export function headersV1Feature(message: LocalMessageIdentity) {
  const subject = (message.subject || '')
    .normalize('NFC')
    .replace(/[ \t\r\n]+/g, ' ')
    .replace(/^ | $/g, '');
  const sender = normalizedAddress(message.from);
  const date =
    message.date instanceof Date
      ? Math.floor(message.date.getTime() / 1000)
      : typeof message.date === 'number'
        ? Math.floor(message.date)
        : null;
  return {
    messageIdHash:
      message.draft || message.deletedStub ? null : headersV1MessageIdHash(message.headerMessageId),
    fromHash: sender ? headersV1Hash(sender) : null,
    subjectHash: subject ? headersV1Hash(subject) : null,
    dateSeconds: Number.isFinite(date) ? date : null,
    dateEstimated: message.dateEstimated !== false,
  };
}

export function matchProtocolV1MailLinks(
  snapshot: ProtocolV1Snapshot,
  localMessages: LocalMessageIdentity[],
  mailboxKey: string,
  accountId: string
): ProtocolV1Match[] {
  if (snapshot.manifest.mailbox_key !== mailboxKey)
    fail('snapshot mailbox_key does not match the local binding.');
  if (!isId(accountId)) fail('local account binding is invalid.');

  const localById = new Map<string, ReturnType<typeof headersV1Feature> & { id: string }>();
  const byMessageId = new Map<string, (ReturnType<typeof headersV1Feature> & { id: string })[]>();
  const byPair = new Map<string, (ReturnType<typeof headersV1Feature> & { id: string })[]>();
  for (const message of localMessages) {
    if (
      message.accountId !== accountId ||
      message.draft ||
      message.deletedStub ||
      !message.id ||
      localById.has(message.id)
    )
      continue;
    const feature = { ...headersV1Feature(message), id: message.id };
    localById.set(message.id, feature);
    if (feature.messageIdHash) {
      const list = byMessageId.get(feature.messageIdHash) || [];
      list.push(feature);
      byMessageId.set(feature.messageIdHash, list);
    }
    if (feature.fromHash && feature.subjectHash) {
      const key = `${feature.fromHash}:${feature.subjectHash}`;
      const list = byPair.get(key) || [];
      list.push(feature);
      byPair.set(key, list);
    }
  }

  const remoteByMessageId = new Map<string, ProtocolV1MailLink[]>();
  for (const link of snapshot.mail_links) {
    if (link.message_id_hash) {
      const list = remoteByMessageId.get(link.message_id_hash) || [];
      list.push(link);
      remoteByMessageId.set(link.message_id_hash, list);
    }
  }

  const candidateLocalIds = new Map<string, string>();
  const matches = snapshot.mail_links.map((link): ProtocolV1Match => {
    const result = (status: ProtocolV1MatchStatus, localId?: string) => ({
      mail_key: link.mail_key,
      status,
      ...(status === 'exact' && localId ? { local_message_id: localId } : {}),
    });
    const exactCandidates = link.message_id_hash ? byMessageId.get(link.message_id_hash) || [] : [];
    if (
      link.message_id_hash &&
      ((remoteByMessageId.get(link.message_id_hash)?.length || 0) > 1 || exactCandidates.length > 1)
    )
      return result('ambiguous');
    if (exactCandidates.length === 1) {
      const local = exactCandidates[0];
      if (link.from_hash && local.fromHash && link.from_hash !== local.fromHash)
        return result('conflict');
      return result('exact', local.id);
    }
    if (!link.date_utc || link.date_estimated || !link.from_hash || !link.subject_hash)
      return result('unmatched');
    const targetSeconds = Date.parse(link.date_utc) / 1000;
    const pair = `${link.from_hash}:${link.subject_hash}`;
    const near = (byPair.get(pair) || []).filter(
      (local) =>
        !local.dateEstimated &&
        local.dateSeconds != null &&
        Math.abs(local.dateSeconds - targetSeconds) <= 600
    );
    if (near.length > 1) return result('ambiguous');
    if (near.length === 1) {
      candidateLocalIds.set(link.mail_key, near[0].id);
      return result('candidate');
    }
    return result('unmatched');
  });

  const candidatesByLocalId = new Map<string, ProtocolV1Match[]>();
  const exactLocalIds = new Set(
    matches.filter((match) => match.status === 'exact').map((match) => match.local_message_id)
  );
  for (const match of matches) {
    const localId = candidateLocalIds.get(match.mail_key);
    if (localId) {
      if (exactLocalIds.has(localId)) {
        match.status = 'ambiguous';
        continue;
      }
      const list = candidatesByLocalId.get(localId) || [];
      list.push(match);
      candidatesByLocalId.set(localId, list);
    }
  }
  for (const competing of candidatesByLocalId.values()) {
    if (competing.length > 1) competing.forEach((match) => (match.status = 'ambiguous'));
  }
  return matches;
}

function compareDirectory(a: ProtocolV1Directory, b: ProtocolV1Directory) {
  return a.order - b.order || (a.dir_id < b.dir_id ? -1 : a.dir_id > b.dir_id ? 1 : 0);
}

export function adaptProtocolV1Snapshot(
  snapshot: ProtocolV1Snapshot,
  matches: ProtocolV1Match[],
  accountId: string,
  folders: ProtocolV1FolderMount[]
): ProtocolV1AdaptedData {
  const children = new Map<string, ProtocolV1Directory[]>();
  const roots = snapshot.directories
    .filter((directory) => directory.parent_id === null)
    .sort(compareDirectory);
  for (const directory of snapshot.directories) {
    if (directory.parent_id != null) {
      const list = children.get(directory.parent_id) || [];
      list.push(directory);
      children.set(directory.parent_id, list);
    }
  }
  for (const list of children.values()) list.sort(compareDirectory);

  const visibleMailKeys = new Map<string, string[]>();
  for (const link of snapshot.mail_links) {
    for (const directoryId of link.dir_ids) {
      const list = visibleMailKeys.get(directoryId) || [];
      list.push(link.mail_key);
      visibleMailKeys.set(directoryId, list);
    }
  }
  const exactMappings: MuseMailMapping[] = matches
    .filter((match) => match.status === 'exact' && match.local_message_id)
    .map((match) => ({ museMailId: match.mail_key, localMessageId: match.local_message_id }));
  const pendingMountIds = new Set<string>();
  const virtualRoots: MuseVirtualDirectory[] = [];

  const markPending = (directoryId: string) => {
    pendingMountIds.add(directoryId);
    (children.get(directoryId) || []).forEach((child) => markPending(child.dir_id));
  };
  const buildNode = (
    directory: ProtocolV1Directory,
    localFolder: ProtocolV1FolderMount,
    nested: boolean
  ): MuseVirtualDirectory => ({
    id: directory.dir_id,
    name: directory.name,
    accountId,
    ...(nested
      ? {}
      : {
          realFolderId: localFolder.id,
          realFolderPath: localFolder.path,
          realFolderRole: localFolder.role || undefined,
          protocolV1Mount: true,
        }),
    museMailIds: visibleMailKeys.get(directory.dir_id) || [],
    children: (children.get(directory.dir_id) || []).map((child) =>
      buildNode(child, localFolder, true)
    ),
  });

  for (const root of roots) {
    const candidates = folders.filter((folder) => {
      if (folder.accountId !== accountId) return false;
      if (root.mount?.role) return folder.role === root.mount.role;
      if (folder.pathDecodeError) return false;
      return folder.path === root.mount?.path || folder.decodedPath === root.mount?.path;
    });
    if (candidates.length !== 1) {
      markPending(root.dir_id);
      continue;
    }
    const localFolder = candidates[0];
    if (root.render === 'anchor') {
      for (const child of children.get(root.dir_id) || []) {
        virtualRoots.push(buildNode(child, localFolder, false));
      }
    } else {
      virtualRoots.push(buildNode(root, localFolder, false));
    }
  }

  return {
    data: { virtualRoots, mailMappings: exactMappings },
    pendingMountIds: [...pendingMountIds],
  };
}

export function protocolV1SnapshotDecision(
  previous: ProtocolV1Snapshot | null,
  next: ProtocolV1Snapshot
): 'accept' | 'same' | 'reject-older' | 'reject-same-revision-different-content' {
  if (!previous || previous.manifest.mailbox_key !== next.manifest.mailbox_key) return 'accept';
  if (next.manifest.revision < previous.manifest.revision) return 'reject-older';
  if (next.manifest.revision > previous.manifest.revision) return 'accept';
  return previous.snapshotDigest === next.snapshotDigest
    ? 'same'
    : 'reject-same-revision-different-content';
}

export function resolveProtocolV1DirectoryAlias(snapshot: ProtocolV1Snapshot, directoryId: string) {
  return (
    snapshot.dir_aliases.find((alias) => alias.from_dir_id === directoryId)?.to_dir_id ||
    directoryId
  );
}

export function protocolV1LocalMatchRecords(
  snapshot: ProtocolV1Snapshot,
  matches: ProtocolV1Match[]
) {
  return {
    mailbox_key: snapshot.manifest.mailbox_key,
    revision: snapshot.manifest.revision,
    matches: matches.map((match) => ({
      mail_key: match.mail_key,
      status: match.status,
      ...(match.status === 'exact' && match.local_message_id
        ? { local_message_id: match.local_message_id }
        : {}),
    })),
  };
}
