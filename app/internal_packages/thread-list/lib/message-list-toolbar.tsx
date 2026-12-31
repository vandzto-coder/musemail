import React from 'react';
import { CSSTransition, TransitionGroup } from 'react-transition-group';
import { Rx, FocusedContentStore, FocusedPerspectiveStore, Thread } from 'mailspring-exports';
import ThreadListStore from './thread-list-store';
import InjectsToolbarButtons, { ToolbarRole } from './injects-toolbar-buttons';

function getObservable() {
  return Rx.Observable.combineLatest(
    Rx.Observable.fromStore(FocusedContentStore),
    ThreadListStore.selectionObservable(),
    Rx.Observable.fromStore(FocusedPerspectiveStore),
    (store, items, perspective) => ({
      focusedThread: store.focused('thread'),
      items,
      isMuseVirtual: !!(perspective.current() as any).virtualFolderId,
    })
  ).map(({ focusedThread, items, isMuseVirtual }) => {
    if (focusedThread) {
      return { items: [focusedThread], isMuseVirtual };
    }
    return { items, isMuseVirtual };
  });
}

const MessageListToolbar = ({
  items,
  injectedButtons,
  isMuseVirtual,
}: {
  items: Thread[];
  injectedButtons?: React.ReactElement;
  isMuseVirtual?: boolean;
}) => {
  if (isMuseVirtual) return null;
  const shouldRender = items.length > 0;

  return (
    <TransitionGroup className="message-toolbar-items" component="div">
      {shouldRender ? (
        <CSSTransition key="buttons" classNames="opacity-125ms" timeout={125}>
          {injectedButtons}
        </CSSTransition>
      ) : undefined}
    </TransitionGroup>
  );
};
MessageListToolbar.displayName = 'MessageListToolbar';

const toolbarProps = {
  getObservable,
  extraRoles: [`MessageList:${ToolbarRole}`],
};

export default InjectsToolbarButtons(MessageListToolbar, toolbarProps);
