import React, { useRef } from 'react';
import ReactDOM from 'react-dom';
import { webUtils } from 'electron';
import { Contact, localized, CanvasUtils, Utils } from 'mailspring-exports';
import {
  FocusContainer,
  MultiselectList,
  ListTabular,
  RetinaImg,
  ListensToFluxStore,
  ListDataSource,
  AccountColorBar,
} from 'mailspring-component-kit';
import { ContactsPerspective, Store } from './Store';
import { writeContactsToTempVCF, importContactsFromPaths } from './VCFImportExport';
import { ContactListContextMenu } from './ContactListContextMenu';
import { displayNameForContact, initialsForContact } from './ContactDisplayName';
import { EnterpriseDirectoryContact } from './EnterpriseDirectory';

function EnterpriseDirectoryList({ contacts }: { contacts: EnterpriseDirectoryContact[] }) {
  const listRef = useRef<HTMLDivElement>(null);
  const selected = Store.selectedEnterpriseContact();
  const activeSelected = selected && contacts.some((contact) => contact.id === selected.id);
  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      if (!Store.search()) return;
      event.preventDefault();
      Store.clearSearch();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (!contacts.length) return;
    event.preventDefault();
    const currentIndex = contacts.findIndex((contact) => contact.id === selected?.id);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex =
      currentIndex < 0 ? 0 : Math.max(0, Math.min(contacts.length - 1, currentIndex + delta));
    const next = contacts[nextIndex];
    Store.setSelectedEnterpriseContact(next.id);
    listRef.current?.querySelector<HTMLElement>(`[data-contact-id="${next.id}"]`)?.focus();
  };

  return (
    <div
      className="enterprise-directory-view"
      style={{ display: 'flex', flex: 1, minWidth: 320, flexDirection: 'column' }}
    >
      <div className="enterprise-directory-search-row">
        <input
          className="contact-search-input"
          type="search"
          aria-label="搜索企业通讯录"
          placeholder="搜索全公司姓名、邮箱、部门或职位"
          value={Store.search()}
          onChange={(event) => Store.setSearch(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && Store.search()) {
              event.preventDefault();
              Store.clearSearch();
            }
          }}
        />
        <span className="enterprise-directory-count" aria-live="polite">
          {contacts.length} 人
        </span>
      </div>
      {contacts.length ? (
        <div
          className="enterprise-directory-list"
          role="listbox"
          aria-label="企业通讯录联系人"
          aria-activedescendant={activeSelected ? `enterprise-contact-${selected.id}` : undefined}
          ref={listRef}
          onKeyDown={onListKeyDown}
          style={{ overflow: 'auto', flex: 1 }}
        >
          {contacts.map((contact) => (
            <div
              id={`enterprise-contact-${contact.id}`}
              className={`enterprise-directory-contact${selected?.id === contact.id ? ' selected' : ''}`}
              role="option"
              aria-selected={selected?.id === contact.id}
              tabIndex={selected?.id === contact.id ? 0 : -1}
              data-contact-id={contact.id}
              key={contact.id}
              title={`${contact.name || contact.email || '未命名联系人'} · ${contact.department}`}
              onFocus={() => Store.setSelectedEnterpriseContact(contact.id)}
              onClick={() => Store.setSelectedEnterpriseContact(contact.id)}
            >
              <span className="enterprise-directory-name">
                {contact.name || contact.email || '未命名联系人'}
              </span>
              <span className="enterprise-directory-department">{contact.department}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="contacts-empty-state enterprise-directory-no-results">
          <div className="message">
            {Store.search() ? '没有匹配的联系人' : '尚未导入企业通讯录'}
          </div>
          {Store.search() && (
            <button type="button" className="btn" onClick={() => Store.clearSearch()}>
              清除搜索
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const ContactColumn = new ListTabular.Column({
  name: 'Item',
  flex: 1,
  resolver: (contact: Contact) => {
    const hue = Utils.hueForString(contact.email);
    return (
      <div className="contact-list-row">
        <div className="contact-list-avatar" style={{ backgroundColor: `hsl(${hue}, 50%, 45%)` }}>
          {initialsForContact(contact)}
        </div>
        <div className="contact-list-name" dir="auto">
          <AccountColorBar accountId={contact.accountId} />
          {displayNameForContact(contact)}
        </div>
      </div>
    );
  },
});

class ContactsListEmpty extends React.Component<{ visible: boolean }> {
  render() {
    return this.props.visible ? (
      <div className="contacts-empty-state">
        <div className="message">{localized('No contacts to display')}</div>
      </div>
    ) : (
      <span />
    );
  }
}

interface ContactListProps {
  search: string;
  listSource: ListDataSource;
  perspective: ContactsPerspective;
}

interface ContactListState {
  draggingFiles: boolean;
}

class ContactListWithData extends React.Component<ContactListProps, ContactListState> {
  _dragCounter = 0;

  refs: {
    list: MultiselectList;
  };

  constructor(props: ContactListProps) {
    super(props);
    this.state = { draggingFiles: false };
  }

  componentDidMount() {
    ReactDOM.findDOMNode(this).addEventListener('contextmenu', this._onShowContextMenu);
  }

  componentWillUnmount() {
    ReactDOM.findDOMNode(this).removeEventListener('contextmenu', this._onShowContextMenu);
  }

  _onShowContextMenu = (event: MouseEvent) => {
    if (!this.refs.list) return;
    const contacts = this.refs.list.itemsForMouseEvent(event) as Contact[];
    if (!contacts || contacts.length === 0) return;
    new ContactListContextMenu(contacts).displayMenu();
  };

  _onDragItems = (event: React.DragEvent, items: Contact[]) => {
    const data = {
      ids: items.map((c) => c.id),
      accountIds: [...new Set(items.map((t) => t.accountId))],
    };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.dropEffect = 'move';

    const canvas = CanvasUtils.canvasForDragging('contacts', data.ids.length);
    event.dataTransfer.setDragImage(canvas, 10, 10);
    event.dataTransfer.setData('mailspring-contacts-data', JSON.stringify(data));
    event.dataTransfer.setData(`mailspring-accounts=${data.accountIds.join(',')}`, '1');

    // Allow the contacts to be dragged to the desktop as a .vcf file.
    try {
      const filePath = writeContactsToTempVCF(items as Contact[]);
      const filename = require('path').basename(filePath);
      // The DownloadURL second segment MUST match the last path component of the URL.
      event.dataTransfer.setData('DownloadURL', `text/vcard:${filename}:file://${filePath}`);
    } catch (err) {
      console.warn('Could not write temp VCF for drag export:', err);
    }
  };

  // --- VCF file drop-into-list handling ---

  _isFileDrag(e: React.DragEvent) {
    return e.dataTransfer.types.includes('Files');
  }

  _onFileDragEnter = (e: React.DragEvent) => {
    if (!this._isFileDrag(e)) return;
    this._dragCounter++;
    if (this._dragCounter === 1) this.setState({ draggingFiles: true });
  };

  _onFileDragLeave = (e: React.DragEvent) => {
    if (!this._isFileDrag(e)) return;
    this._dragCounter--;
    if (this._dragCounter === 0) this.setState({ draggingFiles: false });
  };

  _onFileDragOver = (e: React.DragEvent) => {
    if (!this._isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  _onFileDrop = (e: React.DragEvent) => {
    if (!this._isFileDrag(e)) return;
    e.preventDefault();
    this._dragCounter = 0;
    this.setState({ draggingFiles: false });

    const vcfFiles = Array.from(e.dataTransfer.files).filter((f) => {
      const lower = f.name.toLowerCase();
      return lower.endsWith('.vcf') || lower.endsWith('.vcard');
    });
    if (vcfFiles.length === 0) return;

    const { perspective } = this.props;
    if (!('accountId' in perspective)) {
      require('@electron/remote').dialog.showMessageBox({
        type: 'info',
        title: localized('Select an Account'),
        message: localized(
          'Please select a specific account from the sidebar before importing contacts.'
        ),
        buttons: [localized('OK')],
      });
      return;
    }

    importContactsFromPaths(
      vcfFiles.map((f) => webUtils.getPathForFile(f)),
      perspective.accountId
    );
  };

  render() {
    const { draggingFiles } = this.state;
    if (this.props.perspective.type === 'enterprise') {
      const contacts = Store.enterpriseContactsForPerspective();
      return <EnterpriseDirectoryList contacts={contacts} />;
    }
    return (
      <div
        className={`contact-list-drop-target${draggingFiles ? ' dragging-files' : ''}`}
        style={{ flex: 1, display: 'flex', flexDirection: 'column', position: 'relative' }}
        onDragEnter={this._onFileDragEnter}
        onDragLeave={this._onFileDragLeave}
        onDragOver={this._onFileDragOver}
        onDrop={this._onFileDrop}
      >
        {draggingFiles && (
          <div className="vcf-drop-overlay">
            <div className="vcf-drop-overlay-label">{localized('Drop to Import VCards')}</div>
          </div>
        )}
        <FocusContainer collection="contact">
          <MultiselectList
            ref="list"
            draggable
            key={JSON.stringify(this.props.perspective)}
            className="contact-list"
            columns={[ContactColumn]}
            dataSource={this.props.listSource}
            itemPropsProvider={() => ({})}
            itemHeight={44}
            EmptyComponent={ContactsListEmpty}
            onDragItems={this._onDragItems}
            onDragEnd={() => null}
          />
        </FocusContainer>
      </div>
    );
  }
}

export const ContactList = ListensToFluxStore(ContactListWithData, {
  stores: [Store],
  getStateFromStores: () => ({
    perspective: Store.perspective(),
    listSource: Store.listSource(),
  }),
});

ContactList.displayName = 'ContactList';
ContactList.containerStyles = {
  minWidth: 320,
  maxWidth: 320,
};

interface ContactListSearchWithDataProps {
  search: string;
  setSearch: (search: string) => void;
  perspective: ContactsPerspective;
}

const ContactListSearchWithData = (props: ContactListSearchWithDataProps) => {
  if (props.perspective.type === 'enterprise') return null;
  const searchEl = useRef<HTMLInputElement>(null);
  return (
    <div className="contact-search">
      <div className="contact-search-bar">
        <RetinaImg
          className="search-accessory search"
          name="searchloupe.png"
          mode={RetinaImg.Mode.ContentDark}
          onClick={() => searchEl.current?.focus()}
        />
        <input
          type="text"
          className="contact-search-input"
          ref={searchEl}
          value={props.search}
          placeholder={`${localized('Search')} ${
            props.perspective.type === 'unified'
              ? localized('All Contacts')
              : props.perspective.label
          }`}
          onChange={(e) => props.setSearch(e.currentTarget.value)}
        />
        {props.search.length > 0 && (
          <RetinaImg
            name="searchclear.png"
            className="search-accessory clear"
            mode={RetinaImg.Mode.ContentDark}
            onMouseDown={() => props.setSearch('')}
          />
        )}
      </div>
    </div>
  );
};

export const ContactListSearch = ListensToFluxStore(ContactListSearchWithData, {
  stores: [Store],
  getStateFromStores: () => ({
    perspective: Store.perspective(),
    search: Store.search(),
    setSearch: (s) => Store.setSearch(s),
  }),
});
ContactListSearch.displayName = 'ContactListSearch';
