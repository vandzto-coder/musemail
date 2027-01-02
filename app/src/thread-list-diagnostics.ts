import fs from 'fs';
import path from 'path';

export type ThreadListDiagnosticKind = 'mailbox' | 'virtual' | 'other';
export type ThreadListDiagnosticRole =
  | 'inbox'
  | 'sent'
  | 'archive'
  | 'drafts'
  | 'spam'
  | 'trash'
  | 'snoozed'
  | 'custom'
  | 'none';
export type ThreadListDiagnosticFilter = 'all' | 'unread' | 'attachments';

export interface ThreadListDiagnosticFields {
  listKind?: ThreadListDiagnosticKind;
  folderRole?: ThreadListDiagnosticRole;
  filter?: ThreadListDiagnosticFilter;
  count?: number;
  relatedCount?: number;
  renderedCount?: number;
  loaded?: boolean;
  empty?: boolean;
}

const logPath = path.join(AppEnv.getConfigDirPath(), 'muse', 'muse-snapshot-sync.log');
const lastLoggedSignature = new Map<string, string>();

/** Append only fixed stage names and aggregate counts to the existing sanitized diagnostics log. */
export function appendThreadListDiagnostic(
  stage: string,
  fields: ThreadListDiagnosticFields = {},
  deduplicate = false
) {
  const safeFields: ThreadListDiagnosticFields = {};
  if (fields.listKind) safeFields.listKind = fields.listKind;
  if (fields.folderRole) safeFields.folderRole = fields.folderRole;
  if (fields.filter) safeFields.filter = fields.filter;
  for (const key of ['count', 'relatedCount', 'renderedCount'] as const) {
    const value = fields[key];
    if (Number.isSafeInteger(value) && value >= 0) safeFields[key] = value;
  }
  if (typeof fields.loaded === 'boolean') safeFields.loaded = fields.loaded;
  if (typeof fields.empty === 'boolean') safeFields.empty = fields.empty;

  const signature = JSON.stringify(safeFields);
  if (deduplicate && lastLoggedSignature.get(stage) === signature) return;
  lastLoggedSignature.set(stage, signature);

  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 512 * 1024) {
      const retained = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).slice(-500);
      fs.writeFileSync(logPath, `${retained.join('\n')}\n`, 'utf8');
    }
    fs.appendFileSync(
      logPath,
      `${JSON.stringify({
        at: new Date().toISOString(),
        result: 'list-runtime',
        code: stage,
        revision: null,
        ...safeFields,
      })}\n`,
      'utf8'
    );
  } catch {
    // List diagnostics must never affect mailbox data or rendering.
  }
}
