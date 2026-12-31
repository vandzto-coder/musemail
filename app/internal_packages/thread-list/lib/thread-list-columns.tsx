import React from 'react';
import {
  ListTabular,
  RetinaImg,
  MailLabelSet,
  MailImportantIcon,
  InjectedComponent,
  InjectedComponentSet,
} from 'mailspring-component-kit';

import {
  localized,
  FocusedPerspectiveStore,
  Utils,
  DateUtils,
  AccountStore,
  Thread,
} from 'mailspring-exports';

import { ThreadArchiveQuickAction, ThreadTrashQuickAction } from './thread-list-quick-actions';
import ThreadListParticipants from './thread-list-participants';
import ThreadListIcon from './thread-list-icon';
import { ThreadWithMessagesMetadata } from './types';
import { isVirtualMessageRow } from '../../../src/virtual-message-filter';
import {
  contactLabel,
  counterpartIsInternal,
  mailDirectionFromAddresses,
} from '../../../src/thread-list-ui-utils';
import {
  exactLinkForMessage,
  threadListBusinessMetadata,
} from '../../muse-workbench/lib/workbench-data';

// Get and format either last sent or last received timestamp depending on thread-list being viewed
const ThreadListTimestamp = function ({ thread }: { thread: Thread }) {
  const virtualMessage = isVirtualMessageRow(thread) ? (thread as any).__messages?.[0] : null;
  const rawTimestamp = virtualMessage
    ? virtualMessage.date
    : FocusedPerspectiveStore.current().isSent()
      ? thread.lastMessageSentTimestamp
      : thread.lastMessageReceivedTimestamp;
  const timestamp = rawTimestamp ? DateUtils.shortTimeString(rawTimestamp) : localized('No Date');
  return <span className="timestamp">{timestamp}</span>;
};

ThreadListTimestamp.containerRequired = false;

const subject = function (subj: string) {
  if ((subj || '').trim().length === 0) {
    return <span className="no-subject">{localized('(No Subject)')}</span>;
  } else if (subj.split(/([\uD800-\uDBFF][\uDC00-\uDFFF])/g).length > 1) {
    const subjComponents = [];
    const subjParts = subj.split(/([\uD800-\uDBFF][\uDC00-\uDFFF])/g);
    for (let idx = 0; idx < subjParts.length; idx++) {
      const part = subjParts[idx];
      if (part.match(/([\uD800-\uDBFF][\uDC00-\uDFFF])/g)) {
        subjComponents.push(
          <span className="emoji" key={idx}>
            {part}
          </span>
        );
      } else {
        subjComponents.push(<span key={idx}>{part}</span>);
      }
    }
    return subjComponents;
  } else {
    return subj;
  }
};

const getSnippet = function (thread: ThreadWithMessagesMetadata) {
  const messages = thread.__messages || [];
  if (isVirtualMessageRow(thread)) {
    const exact = messages.find((message) => message.id === (thread as any).virtualMessageId);
    return exact?.snippet || '';
  }
  if (thread.snippet) return thread.snippet;
  if (messages.length === 0) {
    return '';
  }
  for (let ii = messages.length - 1; ii >= 0; ii--) {
    if (messages[ii].snippet) return messages[ii].snippet;
  }
  return null;
};

function DirectionIcon({ direction }: { direction: 'in' | 'out' | 'unknown' }) {
  if (direction === 'unknown') return null;
  const incoming = direction === 'in';
  return (
    <svg
      className={`muse-direction-icon muse-direction-${direction}`}
      viewBox="0 0 16 16"
      aria-label={incoming ? '收件' : '发件'}
      role="img"
    >
      {incoming ? (
        <path d="M12.5 3.5H8.4a4.9 4.9 0 0 0-4.9 4.9v4M3.5 12.4l-2-2m2 2 2-2" />
      ) : (
        <path d="m3.5 12.5 9-9M6 3.5h6.5V10" />
      )}
    </svg>
  );
}

function directionForListItem(thread: ThreadWithMessagesMetadata) {
  if (isVirtualMessageRow(thread)) {
    const message = (thread as any).__messages?.find(
      (item) => item.id === (thread as any).virtualMessageId
    );
    if (!message) return { direction: 'unknown' as const, label: null, internal: false };
    const account = AccountStore.accountForId(message.accountId);
    const link = exactLinkForMessage(message.id, message.accountId);
    const direction = account
      ? mailDirectionFromAddresses(message, account, link?.direction)
      : 'unknown';
    const contact = (items: any[]) => (items || []).map(contactLabel).filter(Boolean);
    const sender = contact(message.from)[0] || null;
    const recipients = [...contact(message.to), ...contact(message.cc)];
    const uniqueRecipients = [...new Set(recipients)];
    const recipientLabel = uniqueRecipients[0]
      ? `${uniqueRecipients[0]}${uniqueRecipients.length > 1 ? ` +${uniqueRecipients.length - 1}` : ''}`
      : null;
    return {
      direction,
      label: direction === 'in' ? sender : direction === 'out' ? recipientLabel : null,
      internal: account ? counterpartIsInternal(direction, message, account) : false,
    };
  }

  const sent = thread.lastMessageSentTimestamp
    ? new Date(thread.lastMessageSentTimestamp).getTime()
    : 0;
  const received = thread.lastMessageReceivedTimestamp
    ? new Date(thread.lastMessageReceivedTimestamp).getTime()
    : 0;
  const direction = sent > received ? 'out' : received > sent ? 'in' : 'unknown';
  return { direction: direction as 'in' | 'out' | 'unknown', label: null, internal: false };
}

const c1 = new ListTabular.Column({
  name: '★',
  resolver: (thread: ThreadWithMessagesMetadata) => {
    if (isVirtualMessageRow(thread)) return null;
    return [
      <ThreadListIcon key="thread-list-icon" thread={thread} />,
      <MailImportantIcon
        key="mail-important-icon"
        thread={thread}
        showIfAvailableForAnyAccount={true}
      />,
      <InjectedComponentSet
        key="injected-component-set"
        inline={true}
        containersRequired={false}
        matching={{ role: 'ThreadListIcon' }}
        className="thread-injected-icons"
        exposedProps={{ thread: thread }}
      />,
    ];
  },
});

const c2 = new ListTabular.Column({
  name: 'Participants',
  width: 200,
  resolver: (thread: ThreadWithMessagesMetadata) => {
    const hasDraft = (thread.__messages || []).find((m) => m.draft);
    if (hasDraft) {
      return (
        <div style={{ display: 'flex' }}>
          <ThreadListParticipants thread={thread} />
          <RetinaImg
            name="icon-draft-pencil.png"
            className="draft-icon"
            mode={RetinaImg.Mode.ContentPreserve}
          />
        </div>
      );
    } else {
      return <ThreadListParticipants thread={thread} />;
    }
  },
});

const c3 = new ListTabular.Column({
  name: 'Message',
  flex: 4,
  resolver: (thread: ThreadWithMessagesMetadata) => {
    let attachment: JSX.Element = null;
    const messages = thread.__messages || [];

    const hasAttachments = isVirtualMessageRow(thread)
      ? messages.some((message) => Utils.showIconForAttachments(message.files))
      : thread.attachmentCount > 0 &&
        messages.find((message) => Utils.showIconForAttachments(message.files));
    if (hasAttachments) {
      attachment = <div className="thread-icon thread-icon-attachment" />;
    }

    return (
      <span className="details">
        {!isVirtualMessageRow(thread) && <MailLabelSet thread={thread} />}
        <span className="subject" dir="auto">
          {isVirtualMessageRow(thread) && (thread as any).virtualIncomingUncertain && (
            <span className="muse-incoming-uncertain">{localized('Needs review')} · </span>
          )}
          {subject(thread.subject)}
        </span>
        <span className="snippet" dir="auto">
          {getSnippet(thread)}
        </span>
        {attachment}
      </span>
    );
  },
});

const c4 = new ListTabular.Column({
  name: 'Date',
  resolver: (thread: ThreadWithMessagesMetadata) => {
    if (isVirtualMessageRow(thread)) {
      return <ThreadListTimestamp thread={thread} />;
    }
    return (
      <InjectedComponent
        className="thread-injected-timestamp"
        fallback={ThreadListTimestamp}
        exposedProps={{ thread: thread }}
        matching={{ role: 'ThreadListTimestamp' }}
      />
    );
  },
});

const c5 = new ListTabular.Column({
  name: 'HoverActions',
  resolver: (thread: ThreadWithMessagesMetadata) => {
    if (isVirtualMessageRow(thread)) return null;
    return (
      <div className="inner">
        <InjectedComponentSet
          key="injected-component-set"
          inline={true}
          containersRequired={false}
          children={[
            <ThreadTrashQuickAction key="thread-trash-quick-action" thread={thread} />,
            <ThreadArchiveQuickAction key="thread-archive-quick-action" thread={thread} />,
          ]}
          matching={{ role: 'ThreadListQuickAction' }}
          className="thread-injected-quick-actions"
          exposedProps={{ thread: thread }}
        />
      </div>
    );
  },
});

const cNarrow = new ListTabular.Column({
  name: 'Item',
  flex: 1,
  resolver: (thread: ThreadWithMessagesMetadata) => {
    const virtual = isVirtualMessageRow(thread);
    const message = virtual ? (thread as any).__messages?.[0] : null;
    const directionInfo = directionForListItem(thread);
    const business = threadListBusinessMetadata(thread);
    const messageCount = virtual ? 0 : (thread.__messages || []).length;
    let attachment: JSX.Element = null;
    const messages = thread.__messages || [];

    const hasAttachments = isVirtualMessageRow(thread)
      ? messages.some((message) => Utils.showIconForAttachments(message.files))
      : thread.attachmentCount > 0 &&
        messages.find((message) => Utils.showIconForAttachments(message.files));
    if (hasAttachments) {
      attachment = <div className="thread-icon thread-icon-attachment" />;
    }

    const timestamp = message?.date || thread.lastMessageReceivedTimestamp;
    const timeGroup = (thread as any).museTimeGroup;
    const startsTimeGroup = (thread as any).museStartsTimeGroup;
    const snippet = business.summary || getSnippet(thread) || '';

    return (
      <div className={`muse-thread-row${startsTimeGroup ? ' has-time-group' : ''}`}>
        {startsTimeGroup && <div className="muse-time-group-heading">{timeGroup}</div>}
        <div className="muse-thread-row-content">
          <div className="muse-row-primary">
            {thread.unread ? <span className="muse-unread-dot" title="未读" /> : null}
            <DirectionIcon direction={directionInfo.direction} />
            <div className="muse-row-counterparty" title={directionInfo.label || thread.subject}>
              {virtual && directionInfo.label ? (
                <>
                  {directionInfo.direction === 'out'
                    ? `我 → ${directionInfo.label}`
                    : directionInfo.label}
                  {directionInfo.internal && <span className="muse-internal-label">内部</span>}
                </>
              ) : (
                <ThreadListParticipants thread={thread} />
              )}
            </div>
            {!virtual && messageCount > 1 && (
              <span className="muse-thread-count" title={`${messageCount} 封邮件`}>
                {messageCount}
              </span>
            )}
            <span className="muse-row-spacer" />
            {attachment}
            <span className="timestamp">
              {timestamp ? DateUtils.shortTimeString(timestamp) : localized('No Date')}
            </span>
          </div>
          <div
            className="subject muse-row-subject"
            dir="auto"
            title={thread.subject || localized('(No Subject)')}
          >
            {subject(thread.subject)}
          </div>
          <div className="muse-row-secondary">
            {business.projectLabel && (
              <span className="muse-project-tag" title={business.projectLabel}>
                {business.projectLabel}
              </span>
            )}
            {business.stateLabel && (
              <span className="muse-business-state" title={business.stateLabel}>
                {business.stateLabel}
              </span>
            )}
            <span className="snippet muse-row-snippet" dir="auto" title={snippet}>
              {snippet}
            </span>
          </div>
        </div>
      </div>
    );
  },
});

export const Narrow = [cNarrow];
export const Wide = [c1, c2, c3, c4, c5];
