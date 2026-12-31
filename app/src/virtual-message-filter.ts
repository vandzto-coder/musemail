export function filterToMessageIds<T extends { id: string }>(
  messages: T[],
  messageIds?: readonly string[] | null
): T[] {
  const allowedIds = messageIds == null ? null : new Set(messageIds);
  return messages.filter((message) => {
    const hidden = typeof (message as any).isHidden === 'function' && (message as any).isHidden();
    return !hidden && (!allowedIds || allowedIds.has(message.id));
  });
}

export function isVirtualMessagePerspective(perspective: unknown): boolean {
  return Boolean((perspective as { virtualFolderId?: string } | null)?.virtualFolderId);
}

export function isVirtualMessageRow(row: unknown): row is { virtualMessageId: string } {
  const messageId = (row as { virtualMessageId?: unknown } | null)?.virtualMessageId;
  return typeof messageId === 'string' && messageId.length > 0;
}

export function isVirtualMessageContext(row: unknown, perspective: unknown): boolean {
  return isVirtualMessageRow(row) || isVirtualMessagePerspective(perspective);
}

/** Resolve a mutation or composer target only when the selected Message is the exact
 * Message represented by the current virtual row and belongs to the current account.
 * Never return the synthetic row id as a native thread id. */
export function resolveVirtualMessageActionTarget(
  row: {
    virtualMessageId?: string;
    virtualThreadId?: string;
    virtualFolderId?: string;
  } | null,
  message: {
    id?: string;
    accountId?: string;
    threadId?: string;
    draft?: boolean;
    isHidden?: () => boolean;
  } | null,
  perspective: {
    virtualFolderId?: string;
    virtualMessageIds?: readonly string[];
    accountIds?: readonly string[];
  } | null
): { accountId: string; messageId: string; threadId: string } | null {
  if (
    !row?.virtualMessageId ||
    !message?.id ||
    !message.accountId ||
    !message.threadId ||
    message.draft ||
    message.isHidden?.() ||
    !perspective?.virtualFolderId ||
    row.virtualFolderId !== perspective.virtualFolderId ||
    row.virtualMessageId !== message.id ||
    row.virtualThreadId !== message.threadId ||
    !perspective.accountIds?.includes(message.accountId) ||
    !perspective.virtualMessageIds?.includes(message.id)
  ) {
    return null;
  }
  return { accountId: message.accountId, messageId: message.id, threadId: message.threadId };
}

/**
 * In the explicitly requested full-conversation view, actions may target any real message in
 * that one real thread. This remains a per-Message target; the synthetic folder row id is never
 * used as a thread id and drafts are not valid source messages.
 */
export function resolveVirtualConversationActionTarget(
  row: { id?: string } | null,
  message: {
    id?: string;
    accountId?: string;
    threadId?: string;
    draft?: boolean;
    isHidden?: () => boolean;
  } | null,
  perspective: {
    virtualThreadView?: boolean;
    virtualThreadId?: string;
    accountIds?: readonly string[];
  } | null
): { accountId: string; messageId: string; threadId: string } | null {
  const threadId = perspective?.virtualThreadId;
  if (
    !perspective?.virtualThreadView ||
    !threadId ||
    row?.id !== threadId ||
    !message?.id ||
    !message.accountId ||
    message.threadId !== threadId ||
    message.draft ||
    message.isHidden?.() ||
    !perspective.accountIds?.includes(message.accountId)
  ) {
    return null;
  }
  return { accountId: message.accountId, messageId: message.id, threadId };
}

export function threadOperationAllowed(perspective: unknown): boolean {
  return !isVirtualMessagePerspective(perspective);
}

/** Build the independent local “all incoming” view from actual MessageFolder placements.
 * Protocol direction is only an exclusion when it explicitly says outbound; unknown mail
 * stays visible so a missing Muse match cannot hide a real incoming copy. */
export function incomingLocalMessageIds<
  T extends {
    id: string;
    accountId: string;
    draft?: boolean;
    folders?: Record<string, number> | null;
    isHidden?: () => boolean;
  },
>(
  messages: readonly T[],
  accountId: string,
  categories: readonly { id: string; role?: string | null }[],
  outboundMessageIds: ReadonlySet<string> = new Set()
): string[] {
  const roleById = new Map(categories.map((category) => [category.id, category.role || null]));
  const excludedRoles = new Set(['drafts', 'sent', 'spam', 'trash']);
  const result = new Set<string>();
  for (const message of messages) {
    if (
      message.accountId !== accountId ||
      !message.id ||
      message.draft ||
      message.isHidden?.() ||
      outboundMessageIds.has(message.id)
    ) {
      continue;
    }
    const hasIncomingPlacement = Object.keys(message.folders || {}).some((folderId) => {
      if (!roleById.has(folderId)) return false;
      return !excludedRoles.has(roleById.get(folderId) || '');
    });
    if (hasIncomingPlacement) result.add(message.id);
  }
  return [...result];
}

export const virtualThreadOperationCommands = [
  'core:mark-as-read',
  'core:mark-as-unread',
  'core:star-item',
  'core:archive-item',
  'core:delete-item',
  'core:remove-from-view',
  'core:gmail-remove-from-view',
  'core:remove-and-previous',
  'core:remove-and-next',
  'core:mark-important',
  'core:mark-unimportant',
  'core:report-as-spam',
  'core:report-not-spam',
  'core:reply',
  'core:reply-all',
  'core:forward',
  'core:forward-as-attachment',
  'core:print-thread',
  'core:find-in-thread',
] as const;

export function disabledVirtualThreadCommandHandlers() {
  const handlers: Record<string, () => undefined> = {};
  virtualThreadOperationCommands.forEach((command) => {
    handlers[command] = () => undefined;
  });
  return handlers;
}

export function messageQuerySelector(
  row: {
    id?: string;
    virtualMessageId?: string;
  } | null
): { id: string } | { threadId: string } | null {
  if (row?.virtualMessageId) return { id: row.virtualMessageId };
  if (row?.id) return { threadId: row.id };
  return null;
}

export function virtualMessageRowId(virtualFolderId: string, messageId: string): string {
  return `muse-virtual-message:${encodeURIComponent(virtualFolderId)}:${encodeURIComponent(messageId)}`;
}

export function uniqueMessageByHeaderId<T extends { headerMessageId?: string | null }>(
  messages: readonly T[],
  headerMessageId: string
): T | null {
  const matches = messages.filter((message) => message.headerMessageId === headerMessageId);
  return matches.length === 1 ? matches[0] : null;
}

export function virtualMessageRows<
  TThread extends { id: string },
  TMessage extends { id: string; date?: Date | number | null },
  TRow,
>(
  threads: TThread[],
  messagesByThread: Map<string, TMessage[]>,
  messageIds: readonly string[],
  createRow: (thread: TThread, message: TMessage) => TRow
): TRow[] {
  const rows = [] as Array<{ row: TRow; date: number; messageId: string }>;

  for (const thread of threads) {
    for (const message of filterToMessageIds(messagesByThread.get(thread.id) || [], messageIds)) {
      const date =
        message.date instanceof Date
          ? message.date.getTime()
          : typeof message.date === 'number'
            ? message.date
            : 0;
      rows.push({ row: createRow(thread, message), date, messageId: message.id });
    }
  }

  rows.sort((a, b) => b.date - a.date || a.messageId.localeCompare(b.messageId));
  return rows.map(({ row }) => row);
}
