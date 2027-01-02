import React from 'react';
import {
  Contact,
  localized,
  Actions,
  AccountStore,
  SyncbackContactTask,
  ContactGroup,
  DatabaseStore,
  TaskQueue,
  WorkspaceStore,
} from 'mailspring-exports';
import { isEqual } from 'underscore';
import { FocusContainer, ListensToFluxStore, ScrollRegion } from 'mailspring-component-kit';
import {
  parse,
  ContactBase,
  ContactInteractorMetadata,
  apply,
  contactSourceForAccount,
  emptyContactForAccount,
} from './ContactInfoMapping';
import { ContactDetailRead } from './ContactDetailRead';
import { ContactDetailEdit } from './ContactDetailEdit';
import { displayNameForContact } from './ContactDisplayName';
import { Store, accountContactsPerspective } from './Store';
import { EnterpriseDirectoryContact } from './EnterpriseDirectory';

interface ContactDetailProps {
  editing: string | 'new' | false;
  newContactAccountId: string | null;
  groups: ContactGroup[];
  contacts: Contact[];
  focusedId?: string;
  perspective?: import('./Store').ContactsPerspective;
  enterpriseContact?: EnterpriseDirectoryContact | null;
}

interface ContactDetailState {
  contact: Contact | null;
  data: ContactBase | null;
  metadata: ContactInteractorMetadata | null;
}

export class ContactDetailWithFocus extends React.Component<
  ContactDetailProps,
  ContactDetailState
> {
  _removeLeaveGuard: () => void;
  _refocusingEdited = false;

  constructor(props: ContactDetailProps) {
    super(props);
    this.state = this.getStateForProps();
  }

  componentDidMount() {
    this._removeLeaveGuard = WorkspaceStore.setSectionLeaveGuard(this._mayLeaveSection);
  }

  componentWillUnmount() {
    this._removeLeaveGuard();
  }

  // Switching sections unmounts the editor, and the typed changes live only in its state.
  _mayLeaveSection = () => {
    const { editing } = this.props;
    const { contact, data } = this.state;
    if (!editing || !contact || isEqual(data, parse(contact).data)) return true;

    const name = editing === 'new' ? localized('New Contact') : displayNameForContact(contact);
    const response = require('@electron/remote').dialog.showMessageBoxSync({
      type: 'question',
      buttons: [localized('Save Changes'), localized('Discard'), localized('Keep editing')],
      defaultId: 0,
      cancelId: 2,
      message: localized('"%@" has unsaved changes.', name),
    });
    if (response === 2) return false;
    if (response === 0) this._queueSave();
    else this.onCancel();
    return true;
  };

  componentDidUpdate(prevProps: ContactDetailProps) {
    const prevContact = prevProps.contacts?.find((c) => c.id === prevProps.focusedId);
    const newContact = this.props.contacts?.find((c) => c.id === this.props.focusedId);

    if (
      isEqual(prevContact, newContact) &&
      prevProps.editing === this.props.editing &&
      prevProps.newContactAccountId === this.props.newContactAccountId
    ) {
      return;
    }
    if (this._refocusingEdited) {
      this._refocusingEdited = false;
      return;
    }
    // Focus follows a click a frame late, so an edit started since still sees the old focus.
    const { editing, focusedId } = this.props;
    if (newContact && focusedId !== prevProps.focusedId && editing !== newContact.id) {
      // The list has already moved focus, so keeping the edit moves it back.
      if (editing && !this._mayLeaveSection()) {
        this._refocusingEdited = true;
        Actions.setFocus({ collection: 'contact', item: editing === 'new' ? null : prevContact });
        return;
      }
      Store.setEditing(false);
    }
    this.setState(this.getStateForProps());
  }

  getStateForProps() {
    const { editing, contacts, focusedId, newContactAccountId } = this.props;

    const contact =
      editing === 'new'
        ? emptyContactForAccount(
            newContactAccountId,
            contactSourceForAccount(newContactAccountId, Store.books())
          )
        : contacts?.find((c) => c.id === focusedId);

    if (!contact) {
      return { metadata: null, data: null, contact: null };
    }

    const { metadata, data } = parse(contact);

    return {
      contact: contact,
      data,
      metadata,
    };
  }

  onCancel = () => {
    Store.setEditing(false);
  };

  _queueSave() {
    const contact = apply(this.state.contact, this.state.data);
    const task = contact.id
      ? SyncbackContactTask.forUpdating({ contact })
      : SyncbackContactTask.forCreating({ contact, accountId: contact.accountId });
    Actions.queueTask(task);
    Store.setEditing(false);
    return task;
  }

  // Only an explicit Save shows the new contact; saving on the way elsewhere leaves the user there.
  onSaveChanges = () => {
    const isNew = !this.state.contact.id;
    const task = this._queueSave();
    if (!isNew) return;

    // Found in Mail and groups don't list a contact created in them.
    const perspective = Store.perspective();
    if (perspective.type === 'found-in-mail' || perspective.type === 'group') {
      Store.setPerspective(
        accountContactsPerspective(AccountStore.accountForId(task.contact.accountId))
      );
    }
    // The sync engine assigns the new contact's id during performLocal.
    TaskQueue.waitForPerformLocal(task)
      .then((t) => DatabaseStore.find<Contact>(Contact, t.contact.id).then((c) => c))
      .then((created) => created && Actions.setFocus({ collection: 'contact', item: created }));
  };

  render() {
    const { editing, groups } = this.props;
    const { data, metadata, contact } = this.state;

    if (!data) {
      return (
        <div className="contact-detail-column">
          <div className="contacts-empty-state">
            <div className="message">{localized('No contact selected.')}</div>
          </div>
        </div>
      );
    }

    return (
      <>
        <ScrollRegion className="contact-detail-column">
          {editing ? (
            <ContactDetailEdit
              key={editing}
              data={data}
              contact={contact}
              metadata={metadata}
              onChange={(changes) => this.setState({ data: { ...data, ...changes } })}
            />
          ) : (
            <ContactDetailRead data={data} contact={contact} metadata={metadata} groups={groups} />
          )}
        </ScrollRegion>
        {editing && (
          <div className="contact-edit-footer">
            <button className={`btn`} onClick={this.onCancel}>
              {localized('Cancel')}
            </button>
            <button className={`btn btn-emphasis`} onClick={this.onSaveChanges}>
              {localized('Save Changes')}
            </button>
          </div>
        )}
      </>
    );
  }
}

export const ContactDetail: React.FunctionComponent<ContactDetailProps> = ListensToFluxStore(
  ({ contacts, editing, newContactAccountId, groups, perspective, enterpriseContact }) => {
    if (perspective?.type === 'enterprise') {
      return (
        <EnterpriseContactDetail contact={enterpriseContact} accountId={perspective.accountId} />
      );
    }
    return (
      <FocusContainer collection="contact">
        <ContactDetailWithFocus
          contacts={contacts}
          editing={editing}
          newContactAccountId={newContactAccountId}
          groups={groups}
          perspective={perspective}
          enterpriseContact={enterpriseContact}
        />
      </FocusContainer>
    );
  },
  {
    stores: [Store],
    getStateFromStores: () => ({
      editing: Store.editing(),
      newContactAccountId: Store.newContactAccountId(),
      groups: Store.groups(),
      contacts: Store.filteredContacts(),
      perspective: Store.perspective(),
      enterpriseContact: Store.selectedEnterpriseContact(),
    }),
  }
);

ContactDetail.displayName = 'ContactDetail';
(ContactDetail as any).containerStyles = {
  minWidth: 360,
  maxWidth: 100000,
};

class EnterpriseContactDetail extends React.Component<
  { contact: EnterpriseDirectoryContact | null; accountId: string },
  { copied: boolean }
> {
  state = { copied: false };
  _copyTimer?: NodeJS.Timeout;

  componentWillUnmount() {
    if (this._copyTimer) clearTimeout(this._copyTimer);
  }

  _copyEmail = () => {
    const { contact } = this.props;
    if (!contact?.emailValid || !contact.email) return;
    require('@electron/remote').clipboard.writeText(contact.email);
    this.setState({ copied: true });
    if (this._copyTimer) clearTimeout(this._copyTimer);
    this._copyTimer = setTimeout(() => this.setState({ copied: false }), 1400);
  };

  _writeEmail = () => {
    const { contact, accountId } = this.props;
    if (!contact?.emailValid || !contact.email) return;
    const recipient = new Contact({
      id: `enterprise-${accountId}-${contact.id}`,
      accountId,
      name: contact.name || contact.email,
      email: contact.email,
      source: 'enterprise',
    });
    Actions.composeNewDraftToRecipient(recipient);
  };

  _field(label: string, value?: string) {
    if (!value) return null;
    return (
      <div className="enterprise-contact-detail-field" key={label}>
        <span className="label">{label}</span>
        <span className="value" title={value}>
          {value}
        </span>
      </div>
    );
  }

  render() {
    const { contact } = this.props;
    if (!contact) {
      return (
        <div className="contact-detail-column enterprise-contact-detail">
          <div className="contacts-empty-state">
            <div className="message">选择联系人查看详情</div>
          </div>
        </div>
      );
    }
    const name = contact.name || contact.email || '未命名联系人';
    return (
      <div className="contact-detail-column enterprise-contact-detail enterprise-contact-detail-open">
        <div className="enterprise-contact-detail-content">
          <button
            className="enterprise-detail-close"
            type="button"
            aria-label="关闭联系人详情"
            title="关闭"
            onClick={() => Store.setSelectedEnterpriseContact(null)}
          >
            ×
          </button>
          <h1 title={name}>{name}</h1>
          {this._field('部门', contact.department)}
          {this._field('邮箱', contact.email || undefined)}
          {this._field('职位', contact.title)}
          {this._field('分机', contact.extension)}
          {this._field('手机', contact.mobile)}
          <div className="enterprise-contact-detail-actions">
            <button
              type="button"
              className="btn btn-emphasis"
              disabled={!contact.emailValid || !contact.email}
              onClick={this._writeEmail}
            >
              写邮件
            </button>
            <button
              type="button"
              className="btn"
              disabled={!contact.emailValid || !contact.email}
              onClick={this._copyEmail}
            >
              {this.state.copied ? '已复制' : '复制邮箱'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
