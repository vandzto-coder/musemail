/* eslint global-require: 0 */

import React from 'react';
import {
  localized,
  Actions,
  TaskQueue,
  GetMessageRFC2822Task,
  EmlUtils,
  Thread,
  Message,
  ComponentRegistry,
  ChangeUnreadTask,
  FocusedPerspectiveStore,
  DatabaseStore,
  MailboxPerspective,
  WorkspaceStore,
} from 'mailspring-exports';
import { RetinaImg, ButtonDropdown, Menu } from 'mailspring-component-kit';
import { developerToolsAvailable } from '../../../src/developer-tools';
import {
  isVirtualMessageContext,
  resolveVirtualConversationActionTarget,
  resolveVirtualMessageActionTarget,
} from '../../../src/virtual-message-filter';

interface MessageControlsProps {
  thread: Thread;
  message: Message;
}

export default class MessageControls extends React.Component<MessageControlsProps> {
  static displayName = 'MessageControls';

  _items() {
    const reply = {
      name: localized('Reply'),
      image: 'ic-dropdown-reply.png',
      select: this._onReply,
    };
    const replyAll = {
      name: localized('Reply All'),
      image: 'ic-dropdown-replyall.png',
      select: this._onReplyAll,
    };
    const forward = {
      name: localized('Forward'),
      image: 'ic-dropdown-forward.png',
      select: this._onForward,
    };

    const showOriginal = {
      name: localized('Show Original'),
      image: 'ic-dropdown-whitespace.png',
      select: this._onShowOriginal,
    };

    const virtual = isVirtualMessageContext(this.props.thread, FocusedPerspectiveStore.current());
    const target = virtual
      ? resolveVirtualMessageActionTarget(
          this.props.thread as any,
          this.props.message,
          FocusedPerspectiveStore.current() as any
        )
      : null;
    const perspective: any = FocusedPerspectiveStore.current();
    const conversationTarget = virtual
      ? resolveVirtualConversationActionTarget(
          this.props.thread as any,
          this.props.message,
          perspective
        )
      : null;
    if (virtual && !target && !conversationTarget) return [];
    const exactReadAction = virtual
      ? {
          name: localized(this.props.message.unread ? 'Mark as read' : 'Mark as unread'),
          image: 'ic-dropdown-whitespace.png',
          select: this._onToggleUnread,
        }
      : null;
    const fullConversationAction =
      virtual && !perspective?.virtualThreadView
        ? {
            name: localized('View full conversation'),
            image: 'ic-dropdown-whitespace.png',
            select: this._onViewFullConversation,
          }
        : null;
    if (!this.props.message.canReplyAll()) {
      return [
        reply,
        forward,
        showOriginal,
        ...(exactReadAction ? [exactReadAction] : []),
        ...(fullConversationAction ? [fullConversationAction] : []),
      ];
    }
    const defaultReplyType = AppEnv.config.get('core.sending.defaultReplyType');
    return defaultReplyType === 'reply-all'
      ? [
          replyAll,
          reply,
          forward,
          showOriginal,
          ...(exactReadAction ? [exactReadAction] : []),
          ...(fullConversationAction ? [fullConversationAction] : []),
        ]
      : [
          reply,
          replyAll,
          forward,
          showOriginal,
          ...(exactReadAction ? [exactReadAction] : []),
          ...(fullConversationAction ? [fullConversationAction] : []),
        ];
  }

  _dropdownMenu(items: Array<{ name: string; image: string; select: () => void }>) {
    const itemContent = (item: { name: string; image: string; select: () => void }) => (
      <span>
        <RetinaImg name={item.image} mode={RetinaImg.Mode.ContentIsMask} />
        &nbsp;&nbsp;{item.name}&nbsp;&nbsp;
      </span>
    );

    return (
      <Menu
        items={items}
        itemKey={(item) => item.name}
        itemContent={itemContent}
        onSelect={(item) => item.select()}
      />
    );
  }

  _onReply = () => {
    const context = this._actionContext();
    if (!context) return;
    Actions.composeReply({
      ...(context.threadId ? { threadId: context.threadId } : { thread: this.props.thread }),
      message: context.message,
      type: 'reply',
      behavior: 'prefer-existing-if-pristine',
      ...(context.virtual ? { requireExactMessage: true } : {}),
      ...(context.popout ? { popout: true } : {}),
    });
  };

  _onReplyAll = () => {
    const context = this._actionContext();
    if (!context) return;
    Actions.composeReply({
      ...(context.threadId ? { threadId: context.threadId } : { thread: this.props.thread }),
      message: context.message,
      type: 'reply-all',
      behavior: 'prefer-existing-if-pristine',
      ...(context.virtual ? { requireExactMessage: true } : {}),
      ...(context.popout ? { popout: true } : {}),
    });
  };

  _onForward = () => {
    const context = this._actionContext();
    if (!context) return;
    Actions.composeForward({
      ...(context.threadId ? { threadId: context.threadId } : { thread: this.props.thread }),
      message: context.message,
      ...(context.virtual ? { requireExactMessage: true } : {}),
      ...(context.popout ? { popout: true } : {}),
    });
  };

  _onToggleUnread = () => {
    const context = this._actionContext();
    if (!context?.virtual) return;
    Actions.queueTask(
      new ChangeUnreadTask({
        messages: [context.message],
        unread: !context.message.unread,
        source: 'Muse virtual message menu',
      })
    );
  };

  _onViewFullConversation = async () => {
    const context = this._actionContext();
    const perspective: any = FocusedPerspectiveStore.current();
    if (!context?.virtual || !perspective?.virtualFolderId) return;
    const thread = await DatabaseStore.find<Thread>(Thread, context.threadId);
    if (!thread) return;
    const fullPerspective = MailboxPerspective.forMuseFullConversation(
      context.message.accountId,
      perspective.realFolderId,
      perspective.virtualFolderId,
      perspective.name,
      context.threadId,
      context.message.id,
      perspective.virtualMessageIds || [context.message.id]
    );
    if (WorkspaceStore.rootSheet() === WorkspaceStore.Sheet.MuseProjects) {
      FocusedPerspectiveStore.setPerspectiveKeepingSection(fullPerspective);
    } else {
      Actions.focusMailboxPerspective(fullPerspective);
    }
    Actions.setFocus({ collection: 'thread', item: thread });
  };

  _actionContext() {
    const { thread, message } = this.props;
    const perspective: any = FocusedPerspectiveStore.current();
    if (!isVirtualMessageContext(thread, perspective)) {
      return {
        message,
        threadId: undefined as string | undefined,
        virtual: false as const,
        popout: false,
      };
    }
    const target = resolveVirtualMessageActionTarget(thread as any, message, perspective);
    if (target) {
      return { message, threadId: target.threadId, virtual: true as const, popout: true };
    }
    const conversationTarget = resolveVirtualConversationActionTarget(
      thread as any,
      message,
      perspective as any
    );
    return conversationTarget
      ? { message, threadId: conversationTarget.threadId, virtual: true as const, popout: false }
      : null;
  }

  _onDownloadEml = () => {
    const { message } = this.props;
    const defaultFilename = EmlUtils.defaultEmlFilename(message.subject);

    AppEnv.showSaveDialog(
      { defaultPath: defaultFilename, title: localized('Save Email') },
      async (savePath: string) => {
        if (!savePath) return;
        const task = new GetMessageRFC2822Task({
          messageId: message.id,
          accountId: message.accountId,
          filepath: savePath,
        });
        Actions.queueTask(task);
        await TaskQueue.waitForPerformRemote(task);
      }
    );
  };

  _onShowActionsMenu = () => {
    const SystemMenu = require('@electron/remote').Menu;
    const SystemMenuItem = require('@electron/remote').MenuItem;

    // Todo: refactor this so that message actions are provided
    // dynamically. Waiting to see if this will be used often.
    const menu = new SystemMenu();
    menu.append(new SystemMenuItem({ label: localized('Log Data'), click: this._onLogData }));
    menu.append(
      new SystemMenuItem({ label: localized('Show Original'), click: this._onShowOriginal })
    );
    menu.append(
      new SystemMenuItem({
        label: localized('Copy Debug Info to Clipboard'),
        click: this._onCopyToClipboard,
      })
    );
    menu.append(new SystemMenuItem({ type: 'separator' }));
    menu.append(
      new SystemMenuItem({ label: localized('Download as .eml'), click: this._onDownloadEml })
    );

    const virtual = isVirtualMessageContext(this.props.thread, FocusedPerspectiveStore.current());
    // Third-party message actions have no single-Message scope contract. Keep them off virtual
    // rows until they can prove their target is the exact Message shown here.
    const actionItems = virtual
      ? []
      : (ComponentRegistry.findComponentsMatching({
          role: 'MessageActionMenuItem',
        }) as Array<{
          getMenuItem: (props: MessageControlsProps) => { label: string; click: () => void };
        }>);
    if (actionItems.length > 0) {
      menu.append(new SystemMenuItem({ type: 'separator' }));
      for (const ActionItem of actionItems) {
        const item = ActionItem.getMenuItem(this.props);
        menu.append(new SystemMenuItem({ label: item.label, click: item.click }));
      }
    }

    menu.popup({});
  };

  _onShowOriginal = async () => {
    const { message } = this.props;
    const filepath = require('path').join(
      require('@electron/remote').app.getPath('temp'),
      message.id
    );
    const task = new GetMessageRFC2822Task({
      messageId: message.id,
      accountId: message.accountId,
      filepath,
    });
    Actions.queueTask(task);
    await TaskQueue.waitForPerformRemote(task);

    // The task can reach "complete" status even when it failed remotely (eg.
    // the message could not be fetched from the server), in which case the
    // file is never written. Verify it exists before trying to display it.
    if (!require('fs').existsSync(filepath)) {
      AppEnv.showErrorDialog(
        localized('Could not retrieve the original message. Please try again.')
      );
      return;
    }

    const { BrowserWindow } = require('@electron/remote');
    const win = new BrowserWindow({
      width: 800,
      height: 600,
      title: `${message.subject} - RFC822`,
      webPreferences: {
        javascript: false,
        nodeIntegration: false,
        devTools: developerToolsAvailable(),
      },
    });
    win.loadURL(`file://${filepath}`).catch((err: Error) => {
      console.error('Show Original window failed to load:', err);
    });
  };

  _onLogData = () => {
    console.log(this.props.message);
    (window as any).__message = this.props.message;
    (window as any).__thread = this.props.thread;
    console.log('Also now available in window.__message and window.__thread');
  };

  _onCopyToClipboard = () => {
    const { message, thread } = this.props;
    const data = `
      AccountID: ${message.accountId}
      Message ID: ${message.id}
      Message Metadata: ${JSON.stringify(message.pluginMetadata, null, '  ')}
      Thread ID: ${thread.id}
      Thread Metadata: ${JSON.stringify(thread.pluginMetadata, null, '  ')}
    `;
    require('@electron/remote').clipboard.writeText(data);
  };

  render() {
    const items = this._items();
    return (
      <div className="message-actions-wrap" onClick={(e) => e.stopPropagation()}>
        <ButtonDropdown
          primaryItem={<RetinaImg name={items[0].image} mode={RetinaImg.Mode.ContentIsMask} />}
          primaryTitle={items[0].name}
          primaryClick={items[0].select}
          closeOnMenuClick
          menu={this._dropdownMenu(items.slice(1))}
        />
        <div
          className="message-actions-ellipsis"
          tabIndex={-1}
          onClick={this._onShowActionsMenu}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              this._onShowActionsMenu();
            }
          }}
        >
          <RetinaImg
            name={'message-actions-ellipsis.png'}
            mode={RetinaImg.Mode.ContentIsMask}
            aria-hidden="true"
          />
        </div>
      </div>
    );
  }
}
