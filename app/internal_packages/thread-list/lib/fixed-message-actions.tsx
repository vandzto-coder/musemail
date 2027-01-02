import React from 'react';
import {
  AccountStore,
  FocusedPerspectiveStore,
  Message,
  MessageStore,
  WorkspaceStore,
} from 'mailspring-exports';
import { RetinaImg } from 'mailspring-component-kit';
import ThreadListStore from './thread-list-store';
import {
  fixedMessageActionTarget,
  MessageActionTargetStore,
} from '../../message-list/lib/message-action-target-store';

type ActionName = 'reply' | 'reply-all' | 'forward';

const ACTIONS: Array<{ name: ActionName; label: string; image: string }> = [
  { name: 'reply', label: '回复', image: 'ic-dropdown-reply.png' },
  { name: 'reply-all', label: '回复全部', image: 'ic-dropdown-replyall.png' },
  { name: 'forward', label: '转发', image: 'ic-dropdown-forward.png' },
];

function focusedComposer() {
  const active = document.activeElement as HTMLElement | null;
  return !!active?.closest(
    '.composer, .compose-container, .draft-editor, .composer-participant-field, .composer-header, .composer-outer-wrap, .muse-composer-editor, [data-compose-focused="true"]'
  );
}

function currentTarget() {
  if (WorkspaceStore.rootSheet() !== WorkspaceStore.Sheet.Threads) return null;
  const thread = MessageStore.thread();
  if (!thread || MessageStore.itemsLoading() || focusedComposer()) return null;
  if ((ThreadListStore.dataSource()?.selection?.count() || 0) > 1) return null;

  const perspective: any = FocusedPerspectiveStore.current();
  const messages = (MessageStore.items() || []).filter((message: Message) => !message.draft);
  const contextKey = MessageActionTargetStore.contextKey(thread, perspective);
  const explicitId = MessageActionTargetStore.selectedMessageId(contextKey);
  const target = fixedMessageActionTarget(messages, thread, perspective, explicitId);
  if (
    !target ||
    target.accountId !== thread.accountId ||
    !AccountStore.accountForId(target.accountId)
  ) {
    return null;
  }

  return { target, thread, contextKey };
}

function tooltipFor(action: ActionName, message: Message) {
  const sender = message.from?.[0]?.displayName({ compact: true }) || '未知发件人';
  const date = message.date ? new Date(message.date).toLocaleString() : '日期未知';
  return `${ACTIONS.find((item) => item.name === action)?.label}：${sender} · ${date}`;
}

export default class FixedMessageActions extends React.Component<
  Record<string, never>,
  { revision: number }
> {
  static displayName = 'FixedMessageActions';
  static containerRequired = false;

  state = { revision: 0 };
  _unsubscribers: Array<() => void> = [];

  componentDidMount() {
    [
      MessageStore,
      FocusedPerspectiveStore,
      WorkspaceStore,
      ThreadListStore,
      MessageActionTargetStore,
    ].forEach((store: any) => {
      if (typeof store.listen === 'function')
        this._unsubscribers.push(store.listen(this._onStoreChange));
    });
    document.addEventListener('focusin', this._onFocusChange);
    document.addEventListener('focusout', this._onFocusChange);
  }

  componentWillUnmount() {
    this._unsubscribers.forEach((unsubscribe) => unsubscribe());
    document.removeEventListener('focusin', this._onFocusChange);
    document.removeEventListener('focusout', this._onFocusChange);
  }

  _onStoreChange = () => this.setState(({ revision }) => ({ revision: revision + 1 }));
  _onFocusChange = () => this.setState(({ revision }) => ({ revision: revision + 1 }));

  _runAction = (action: ActionName) => {
    const current = currentTarget();
    if (!current) return;
    document.dispatchEvent(
      new CustomEvent('muse:fixed-message-action', {
        detail: { action, targetId: current.target.id, contextKey: current.contextKey },
      })
    );
  };

  render() {
    const current = currentTarget();
    if (WorkspaceStore.rootSheet() !== WorkspaceStore.Sheet.Threads) return null;
    return (
      <div className="fixed-message-actions" role="toolbar" aria-label="邮件操作">
        {ACTIONS.map((action) => {
          const title = current ? tooltipFor(action.name, current.target) : action.label;
          return (
            <button
              key={action.name}
              className="fixed-message-action"
              type="button"
              disabled={!current}
              title={title}
              aria-label={title}
              onClick={() => this._runAction(action.name)}
            >
              <RetinaImg
                name={action.image}
                mode={RetinaImg.Mode.ContentIsMask}
                aria-hidden="true"
              />
              <span>{action.label}</span>
            </button>
          );
        })}
      </div>
    );
  }
}
