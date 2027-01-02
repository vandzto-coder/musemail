import MailspringStore from 'mailspring-store';
import { FocusedPerspectiveStore, Message, Thread } from 'mailspring-exports';
import {
  isVirtualMessageContext,
  resolveVirtualConversationActionTarget,
  resolveVirtualMessageActionTarget,
} from '../../../src/virtual-message-filter';

/** Resolve only a real, non-draft Message from the active conversation context. */
export function fixedMessageActionTarget(
  messages: Message[],
  thread: Thread | null,
  perspective: any,
  selectedMessageId: string | null
): Message | null {
  if (!thread) return null;
  const available = messages.filter((message) => !message.draft);
  const virtual = isVirtualMessageContext(thread, perspective);
  let target: Message | undefined;

  if (selectedMessageId) {
    target = available.find((message) => message.id === selectedMessageId);
    if (!target) return null;
  } else if ((thread as any).virtualMessageId) {
    target = available.find((message) => message.id === (thread as any).virtualMessageId);
  } else if (!virtual) {
    target = available[available.length - 1];
  }

  if (!target || target.accountId !== thread.accountId) return null;
  const expectedThreadId = (thread as any).virtualThreadId || thread.id;
  if (target.threadId !== expectedThreadId) return null;
  if (!virtual) return target;

  const resolved = (thread as any).virtualMessageId
    ? resolveVirtualMessageActionTarget(thread as any, target, perspective)
    : resolveVirtualConversationActionTarget(thread as any, target, perspective);
  return resolved && resolved.messageId === target.id && resolved.accountId === target.accountId
    ? target
    : null;
}

/**
 * Keeps only the user's explicit message choice. The native conversation default and the
 * virtual row's exact Message are resolved from current stores at action time.
 */
class MessageActionTargetStoreClass extends MailspringStore {
  _contextKey: string | null = null;
  _messageId: string | null = null;

  contextKey(thread: Thread | null, perspective = FocusedPerspectiveStore.current()) {
    if (!thread) return null;
    const serialized =
      typeof (perspective as any).toJSON === 'function'
        ? (perspective as any).toJSON()
        : perspective;
    return JSON.stringify({
      threadId: thread.id,
      accountId: thread.accountId,
      perspective: serialized,
    });
  }

  selectedMessageId(contextKey: string | null) {
    return contextKey && contextKey === this._contextKey ? this._messageId : null;
  }

  setTarget(contextKey: string, messageId: string) {
    if (this._contextKey === contextKey && this._messageId === messageId) return;
    this._contextKey = contextKey;
    this._messageId = messageId;
    this.trigger();
  }

  clearForContext(contextKey: string | null) {
    if (!this._contextKey || this._contextKey === contextKey) return;
    this._contextKey = contextKey;
    this._messageId = null;
    this.trigger();
  }

  clearTarget(contextKey: string | null) {
    if (this._contextKey !== contextKey || this._messageId === null) return;
    this._messageId = null;
    this.trigger();
  }
}

export const MessageActionTargetStore = new MessageActionTargetStoreClass();
