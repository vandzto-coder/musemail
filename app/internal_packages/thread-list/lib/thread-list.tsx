import React from 'react';
import ReactDOM from 'react-dom';
import classnames from 'classnames';

import {
  MultiselectList,
  FocusContainer,
  EmptyListState,
  FluxContainer,
  SyncingListState,
} from 'mailspring-component-kit';

import {
  Actions,
  Utils,
  CanvasUtils,
  DragDropTypes,
  ChangeStarredTask,
  ChangeFolderTask,
  ChangeLabelsTask,
  DOMUtils,
  ExtensionRegistry,
  FocusedContentStore,
  FocusedPerspectiveStore,
  FolderSyncProgressStore,
  Thread,
  Message,
  ChangeUnreadTask,
  TaskFactory,
  localized,
} from 'mailspring-exports';

import * as ThreadListColumns from './thread-list-columns';
import ThreadListScrollTooltip from './thread-list-scroll-tooltip';
import ThreadListStore from './thread-list-store';
import ThreadListContextMenu from './thread-list-context-menu';
import { threadAriaLabel } from './thread-list-aria-utils';
import InboxViewControls from './inbox-view-controls';
import {
  disabledVirtualThreadCommandHandlers,
  isVirtualMessagePerspective,
  resolveVirtualMessageActionTarget,
  threadOperationAllowed,
} from '../../../src/virtual-message-filter';

function ThreadListLayout({ dataSource, list }: { dataSource: any; list: React.ReactElement }) {
  return (
    <div className="muse-thread-list-shell">
      {document.body.classList.contains('muse-wb') && <InboxViewControls />}
      <FocusContainer collection="thread">
        {React.cloneElement(list, { dataSource })}
      </FocusContainer>
    </div>
  );
}

class ThreadList extends React.Component<
  Record<string, unknown>,
  { style: string; syncing: boolean; museWorkbench: boolean }
> {
  static displayName = 'ThreadList';

  static containerStyles = {
    minWidth: DOMUtils.getWorkspaceCssNumberProperty('thread-list-min-width', 100),
    maxWidth: DOMUtils.getWorkspaceCssNumberProperty('thread-list-max-width', 3000),
  };

  refs: {
    list: MultiselectList;
  };

  unsub?: () => void;

  constructor(props) {
    super(props);
    this.state = {
      style: 'unknown',
      syncing: false,
      museWorkbench: document.body.classList.contains('muse-wb'),
    };
  }

  componentDidMount() {
    this.unsub = FolderSyncProgressStore.listen(() =>
      this.setState({
        syncing: FocusedPerspectiveStore.current().hasSyncingCategories(),
      })
    );
    window.addEventListener('resize', this._onResize, true);
    ReactDOM.findDOMNode(this).addEventListener('contextmenu', this._onShowContextMenu);
    this._onResize();
  }

  shouldComponentUpdate(
    nextProps: Record<string, unknown>,
    nextState: { style: string; syncing: boolean; museWorkbench: boolean }
  ) {
    return !Utils.isEqualReact(this.props, nextProps) || !Utils.isEqualReact(this.state, nextState);
  }

  componentWillUnmount() {
    this.unsub();
    window.removeEventListener('resize', this._onResize, true);
    ReactDOM.findDOMNode(this).removeEventListener('contextmenu', this._onShowContextMenu);
  }

  _getFooter() {
    if (!this.state.syncing) {
      return null;
    }
    if (ThreadListStore.dataSource().count() <= 0) {
      return null;
    }
    return <SyncingListState />;
  }

  render() {
    let columns, itemHeight;
    const perspective = FocusedPerspectiveStore.current();
    const isVirtual = isVirtualMessagePerspective(perspective);
    if (this.state.style === 'wide') {
      columns = ThreadListColumns.Wide;
      itemHeight = document.body.classList.contains('muse-wb')
        ? 76
        : DOMUtils.getWorkspaceCssNumberProperty('thread-list-item-height-wide', 36);
    } else {
      columns = ThreadListColumns.Narrow;
      itemHeight = document.body.classList.contains('muse-wb')
        ? 76
        : DOMUtils.getWorkspaceCssNumberProperty('thread-list-item-height-narrow', 85);
    }

    return (
      <FluxContainer
        stores={[ThreadListStore]}
        getStateFromStores={() => {
          return { dataSource: ThreadListStore.dataSource() };
        }}
      >
        <ThreadListLayout
          dataSource={ThreadListStore.dataSource()}
          list={
            <MultiselectList
              ref="list"
              footer={this._getFooter()}
              draggable={!isVirtual}
              columns={columns}
              itemPropsProvider={this._threadPropsProvider}
              itemHeight={itemHeight}
              className={`thread-list thread-list-${this.state.style}`}
              scrollTooltipComponent={ThreadListScrollTooltip}
              EmptyComponent={EmptyListState}
              ariaLabel={FocusedPerspectiveStore.current().name || localized('Threads')}
              ariaLabelForItem={(thread) => threadAriaLabel(thread)}
              keymapHandlers={{
                'thread-list:select-read': this._onSelectRead,
                'thread-list:select-unread': this._onSelectUnread,
                'thread-list:select-starred': this._onSelectStarred,
                'thread-list:select-unstarred': this._onSelectUnstarred,
                'thread-list:mark-all-as-read': isVirtual ? () => undefined : this._onMarkAllAsRead,
                ...(isVirtual ? disabledVirtualThreadCommandHandlers() : {}),
              }}
              onDoubleClick={(thread) => {
                if (threadOperationAllowed(perspective)) Actions.popoutThread(thread);
              }}
              onDragItems={this._onDragItems}
              onDragEnd={this._onDragEnd}
            />
          }
        />
      </FluxContainer>
    );
  }

  _threadPropsProvider(item: Thread) {
    const perspective = FocusedPerspectiveStore.current();
    let classes = classnames({
      unread: item.unread,
    });
    classes += ExtensionRegistry.ThreadList.extensions()
      .filter((ext) => ext.cssClassNamesForThreadListItem != null)
      .reduce((prev, ext) => prev + ' ' + ext.cssClassNamesForThreadListItem(item), ' ');

    const props: any = { className: classes };

    if (isVirtualMessagePerspective(perspective)) {
      props.shouldEnableSwipe = () => false;
      props.onSwipeRight = (callback: (success: boolean) => void) => callback(false);
      return props;
    }

    props.shouldEnableSwipe = () => {
      if (AppEnv.config.get('core.reading.swipeDisabled')) {
        return false;
      }
      const perspective = FocusedPerspectiveStore.current();
      const tasks = perspective.tasksForRemovingItems([item], 'Swipe');
      return tasks.length > 0;
    };

    props.onSwipeRightClass = () => {
      const perspective = FocusedPerspectiveStore.current();
      const tasks = perspective.tasksForRemovingItems([item], 'Swipe');
      if (tasks.length === 0) {
        return null;
      }

      // TODO this logic is brittle
      const task = tasks[0];
      const name =
        task instanceof ChangeStarredTask
          ? 'unstar'
          : task instanceof ChangeFolderTask
            ? task.folder.name
            : task instanceof ChangeLabelsTask
              ? 'archive'
              : 'remove';

      return `swipe-${name}`;
    };

    props.onSwipeRight = function (callback: (success: boolean) => void) {
      const perspective = FocusedPerspectiveStore.current();
      const tasks = perspective.tasksForRemovingItems([item], 'Swipe');
      if (tasks.length === 0) {
        callback(false);
      }
      Actions.closePopover();
      Actions.queueTasks(tasks);
      callback(true);
    };

    // Technically this should be exposed as an API so thread-snooze can register for this
    // behavior, but for now we just check for it explicitly.
    const snoozePresent = AppEnv.packages.isPackageActive('thread-snooze');

    if (snoozePresent && FocusedPerspectiveStore.current().isInbox()) {
      props.onSwipeLeftClass = 'swipe-snooze';
      props.onSwipeCenter = () => {
        Actions.closePopover();
      };
      props.onSwipeLeft = (callback: (success: boolean) => void) => {
        // TODO this should be grabbed from elsewhere
        const SnoozePopover = require('../../thread-snooze/lib/snooze-popover').default;

        const element = document.querySelector(`[data-item-id="${item.id}"]`);
        const originRect = element.getBoundingClientRect();
        Actions.openPopover(<SnoozePopover threads={[item]} swipeCallback={callback} />, {
          originRect,
          direction: 'right',
          fallbackDirection: 'down',
        });
      };
    }

    return props;
  }

  _onSyncStatusChanged = () => {
    const syncing = FocusedPerspectiveStore.current().hasSyncingCategories();
    this.setState({ syncing });
  };

  _onShowContextMenu = (event: MouseEvent) => {
    if (isVirtualMessagePerspective(FocusedPerspectiveStore.current())) {
      event.preventDefault();
      const list = this.refs.list as any;
      const clickedId = list?.itemIdAtPoint(event.clientX, event.clientY);
      const row = clickedId ? list?.props?.dataSource?.getById(clickedId) : null;
      const message = row?.__messages?.find((item: Message) => item.id === row.virtualMessageId);
      const perspective: any = FocusedPerspectiveStore.current();
      const target = resolveVirtualMessageActionTarget(row, message, perspective);
      if (!target || !message) return;

      const items: any[] = [
        {
          label: localized('Reply'),
          click: () =>
            Actions.composeReply({
              threadId: target.threadId,
              message,
              type: 'reply',
              behavior: 'prefer-existing-if-pristine',
              popout: true,
            }),
        },
      ];
      if (message.canReplyAll()) {
        items.push({
          label: localized('Reply All'),
          click: () =>
            Actions.composeReply({
              threadId: target.threadId,
              message,
              type: 'reply-all',
              behavior: 'prefer-existing-if-pristine',
              popout: true,
            }),
        });
      }
      items.push(
        {
          label: localized('Forward'),
          click: () => Actions.composeForward({ threadId: target.threadId, message, popout: true }),
        },
        { type: 'separator' },
        {
          label: localized(message.unread ? 'Mark as read' : 'Mark as unread'),
          click: () =>
            Actions.queueTask(
              new ChangeUnreadTask({
                messages: [message],
                unread: !message.unread,
                source: 'Muse virtual message context menu',
              })
            ),
        }
      );
      require('@electron/remote')
        .Menu.buildFromTemplate(items)
        .popup({ x: Math.round(event.clientX), y: Math.round(event.clientY) });
      return;
    }
    const items = this.refs.list.itemsForMouseEvent(event);
    if (!items || items.length === 0) {
      event.preventDefault();
      return;
    }
    new ThreadListContextMenu({
      threadIds: items.map((t) => t.id),
      accountIds: [...new Set(items.map((t) => t.accountId))],
      perspective: FocusedPerspectiveStore.current(),
    }).displayMenu();
  };

  _onDragItems = (event: React.DragEvent, items: Thread[]) => {
    if (isVirtualMessagePerspective(FocusedPerspectiveStore.current())) {
      event.preventDefault();
      return;
    }
    const data = {
      threadIds: items.map((t) => t.id),
      accountIds: [...new Set(items.map((t) => t.accountId))],
    };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.dropEffect = 'move';

    const canvas = CanvasUtils.canvasForDragging('threads', data.threadIds.length);
    event.dataTransfer.setDragImage(canvas, 10, 10);
    event.dataTransfer.setData(DragDropTypes.ThreadsDragType, JSON.stringify(data));
    event.dataTransfer.setData(
      `${DragDropTypes.AccountsDragTypePrefix}${data.accountIds.join(',')}`,
      '1'
    );
  };

  _onDragEnd = (event: React.DragEvent) => {};

  _onResize = (event?: any) => {
    const narrowStyleWidth = DOMUtils.getWorkspaceCssNumberProperty(
      'thread-list-narrow-style-width',
      540
    );
    const current = this.state.style;
    const desired =
      (ReactDOM.findDOMNode(this) as HTMLElement).offsetWidth < narrowStyleWidth
        ? 'narrow'
        : 'wide';
    const museWorkbench = document.body.classList.contains('muse-wb');
    if (current !== desired || this.state.museWorkbench !== museWorkbench) {
      this.setState({ style: desired, museWorkbench });
    }
  };

  _threadsForKeyboardAction() {
    if (!ThreadListStore.dataSource()) {
      return null;
    }
    const focused = FocusedContentStore.focused('thread');
    if (focused) {
      return [focused];
    } else if (ThreadListStore.dataSource().selection.count() > 0) {
      return ThreadListStore.dataSource().selection.items();
    } else {
      return null;
    }
  }

  _onSelectRead = () => {
    const dataSource = ThreadListStore.dataSource();
    const items = dataSource.itemsCurrentlyInViewMatching((item) => !(item as Thread).unread);
    this.refs.list.handler().onSelect(items);
  };

  _onSelectUnread = () => {
    const dataSource = ThreadListStore.dataSource();
    const items = dataSource.itemsCurrentlyInViewMatching((item) => (item as Thread).unread);
    this.refs.list.handler().onSelect(items);
  };

  _onSelectStarred = () => {
    const dataSource = ThreadListStore.dataSource();
    const items = dataSource.itemsCurrentlyInViewMatching((item) => (item as Thread).starred);
    this.refs.list.handler().onSelect(items);
  };

  _onSelectUnstarred = () => {
    const dataSource = ThreadListStore.dataSource();
    const items = dataSource.itemsCurrentlyInViewMatching((item) => !(item as Thread).starred);
    this.refs.list.handler().onSelect(items);
  };

  _onMarkAllAsRead = () => {
    if (isVirtualMessagePerspective(FocusedPerspectiveStore.current())) return;
    const dataSource = ThreadListStore.dataSource();
    const items = dataSource.itemsCurrentlyInViewMatching(
      (item) => (item as Thread).unread
    ) as Thread[];

    if (items.length === 0) {
      return;
    }

    Actions.queueTask(
      TaskFactory.taskForSettingUnread({
        threads: items,
        unread: false,
        source: 'Toolbar Button: Thread List',
      })
    );
    Actions.popSheet();
  };
}

export default ThreadList;
