import React from 'react';
import {
  Actions,
  DatabaseStore,
  FocusedPerspectiveStore,
  MailboxPerspective,
  Message,
  Thread,
  localized,
} from 'mailspring-exports';
import { ScrollRegion } from 'mailspring-component-kit';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import { virtualMessageRowId } from '../../../src/virtual-message-filter';
import {
  boundWorkbenchData,
  exactLocalMessageIdsForProject,
  loadExactProjectMessages,
  stringField,
  dateOrPendingField,
  exactLinkForMessage,
} from './workbench-data';

interface RootState {
  revision: number | null;
  snapshot: any;
  accountId: string | null;
  selectedProjectId: string | null;
  messages: Message[];
  loading: boolean;
}

const DATE_LABELS: Record<string, string> = {
  pmc: 'PMC',
  customer_promised: localized('Customer promised'),
  planned_ship: localized('Planned shipment'),
  actual_ship: localized('Actual shipment'),
};

export default class MuseWorkbenchRoot extends React.Component<Record<string, never>, RootState> {
  static displayName = 'MuseWorkbenchProjects';

  _unlisten?: () => void;
  _request = 0;

  state: RootState = {
    revision: MuseVirtualDirectoryStore.protocolSnapshotRevision(),
    snapshot: boundWorkbenchData()?.snapshot || null,
    accountId: boundWorkbenchData()?.accountId || null,
    selectedProjectId: AppEnv.savedState.museWorkbenchSelectedProjectId || null,
    messages: [],
    loading: false,
  };

  componentDidMount() {
    this._unlisten = MuseVirtualDirectoryStore.listen(() => this._refresh());
    this._refresh();
  }

  componentWillUnmount() {
    this._unlisten?.();
    this._request++;
  }

  _refresh = () => {
    const bound = boundWorkbenchData();
    const projects = bound?.snapshot.projects || [];
    const saved = AppEnv.savedState.museWorkbenchSelectedProjectId;
    const selectedProjectId = projects.some((project) => project.project_id === saved)
      ? saved
      : projects[0]?.project_id || null;
    const request = ++this._request;
    this.setState(
      {
        revision: bound?.snapshot.manifest.revision || null,
        snapshot: bound?.snapshot || null,
        accountId: bound?.accountId || null,
        selectedProjectId,
        loading: Boolean(selectedProjectId && bound?.accountId),
      },
      async () => {
        if (selectedProjectId) AppEnv.savedState.museWorkbenchSelectedProjectId = selectedProjectId;
        const messages =
          selectedProjectId && bound?.accountId
            ? await loadExactProjectMessages(selectedProjectId, bound.accountId)
            : [];
        if (request === this._request) this.setState({ messages, loading: false });
      }
    );
  };

  _selectProject = async (projectId: string) => {
    AppEnv.savedState.museWorkbenchSelectedProjectId = projectId;
    const accountId = this.state.accountId;
    const request = ++this._request;
    this.setState({ selectedProjectId: projectId, messages: [], loading: true });
    const messages = accountId ? await loadExactProjectMessages(projectId, accountId) : [];
    if (request === this._request) this.setState({ messages, loading: false });
  };

  _openMessage = async (message: Message) => {
    const { accountId, selectedProjectId } = this.state;
    if (!accountId || !selectedProjectId || message.accountId !== accountId) return;
    const thread = await DatabaseStore.find<Thread>(Thread, message.threadId);
    if (!thread || message.draft || message.isHidden()) return;
    const localMessageIds = exactLocalMessageIdsForProject(selectedProjectId, accountId);
    const folderId = `muse-project-${selectedProjectId}`;
    const perspective = MailboxPerspective.forMuseVirtualDirectory(
      accountId,
      'muse-projects',
      folderId,
      this._project()?.title || localized('Project mail'),
      localMessageIds
    );
    FocusedPerspectiveStore.setPerspectiveKeepingSection(perspective);
    const row: any = new Thread(thread);
    row.id = virtualMessageRowId(folderId, message.id);
    row.virtualMessageId = message.id;
    row.virtualThreadId = thread.id;
    row.virtualFolderId = folderId;
    row.__messages = [message];
    row.subject = message.subject || '';
    row.snippet = message.snippet || '';
    row.unread = !!message.unread;
    row.starred = !!message.starred;
    row.attachmentCount = (message.files || []).length;
    row.firstMessageTimestamp = message.date;
    row.lastMessageReceivedTimestamp = message.date;
    row.lastMessageSentTimestamp = message.date;
    Actions.setFocus({ collection: 'thread', item: row });
  };

  _project() {
    return this.state.snapshot?.projects?.find(
      (project) => project.project_id === this.state.selectedProjectId
    );
  }

  _writeNewMessage = () => {
    // The editor remains blank. The project id travels only as ephemeral window context,
    // never as draft metadata, recipient, MIME content, signature, or quoted text.
    Actions.composeNewBlankDraft({ museProjectId: this.state.selectedProjectId });
  };

  render() {
    const { snapshot, accountId, selectedProjectId, messages, loading, revision } = this.state;
    const projects = snapshot?.projects || [];
    const project = this._project();
    const customer = project
      ? snapshot.customers.find((item) => item.customer_id === project.customer_id)
      : null;
    const keyDates = project?.key_dates || {};

    return (
      <ScrollRegion className="muse-project-scroll">
        <main className="muse-project-page">
          <header className="muse-workbench-header">
            <div>
              <div className="muse-eyebrow">{localized('Muse Workbench')}</div>
              <h1>{localized('Project overview')}</h1>
            </div>
            {project && (
              <button type="button" className="muse-primary-button" onClick={this._writeNewMessage}>
                {localized('Write email')}
              </button>
            )}
          </header>
          {!snapshot ? (
            <div className="muse-empty-state">
              <h2>{localized('Project snapshot unavailable')}</h2>
              <p>{localized('Mail remains available. No project data has been loaded.')}</p>
            </div>
          ) : (
            <div className="muse-project-layout">
              <nav className="muse-project-list" aria-label={localized('Projects')}>
                <div className="muse-section-title">{localized('Projects')}</div>
                {projects.map((item) => {
                  const owner = snapshot.customers.find(
                    (entry) => entry.customer_id === item.customer_id
                  );
                  return (
                    <button
                      type="button"
                      key={item.project_id}
                      className={`muse-project-choice ${
                        item.project_id === selectedProjectId ? 'is-selected' : ''
                      }`}
                      onClick={() => this._selectProject(item.project_id)}
                    >
                      <span>{item.title}</span>
                      {stringField(owner?.name) && <small>{owner.name}</small>}
                    </button>
                  );
                })}
              </nav>
              <section className="muse-project-detail" aria-live="polite">
                {project ? (
                  <>
                    <div className="muse-project-heading">
                      <div>
                        <div className="muse-customer-label">
                          {stringField(customer?.name) || localized('Customer')}
                        </div>
                        <h2>{project.title}</h2>
                      </div>
                      {stringField(project.status) && (
                        <span className="muse-status-pill">{project.status}</span>
                      )}
                    </div>
                    <div className="muse-project-facts">
                      {stringField(project.po) && (
                        <div className="muse-fact">
                          <span>{localized('PO')}</span>
                          <strong>{project.po}</strong>
                        </div>
                      )}
                      {stringField(project.next_step) && (
                        <div className="muse-fact muse-next-step">
                          <span>{localized('Next step')}</span>
                          <strong>{project.next_step}</strong>
                        </div>
                      )}
                      {Object.keys(DATE_LABELS).map((key) => {
                        const date = dateOrPendingField(keyDates[key]);
                        return (
                          <div className="muse-fact" key={key}>
                            <span>{DATE_LABELS[key]}</span>
                            <strong>{date}</strong>
                          </div>
                        );
                      })}
                    </div>
                    <div className="muse-project-mail-heading">
                      <div>
                        <h3>{localized('Project correspondence')}</h3>
                        <span>{messages.length}</span>
                      </div>
                      {revision != null && (
                        <small>
                          {localized('Snapshot revision')} {revision}
                        </small>
                      )}
                    </div>
                    {loading ? (
                      <div className="muse-loading">{localized('Loading messages…')}</div>
                    ) : messages.length === 0 ? (
                      <div className="muse-empty-state compact">
                        {localized('No exact matched messages for this project.')}
                      </div>
                    ) : (
                      <div className="muse-mail-timeline">
                        {messages.map((message) => {
                          const messageLink = accountId
                            ? exactLinkForMessage(message.id, accountId)
                            : null;
                          const summary = messageLink?.summary;
                          return (
                            <button
                              type="button"
                              key={message.id}
                              className="muse-mail-row"
                              onClick={() => this._openMessage(message)}
                            >
                              <span className="muse-mail-marker" aria-hidden="true" />
                              <span className="muse-mail-copy">
                                <strong>{message.subject || localized('(No Subject)')}</strong>
                                <span>
                                  {message.from
                                    ?.map((person) => person.name || person.email)
                                    .join(', ')}
                                </span>
                                {stringField(summary) ? (
                                  <small>{summary}</small>
                                ) : (
                                  <small>{localized('No per-message summary supplied.')}</small>
                                )}
                              </span>
                              <time>
                                {message.date ? new Date(message.date).toLocaleDateString() : ''}
                              </time>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="muse-empty-state">{localized('No project is selected.')}</div>
                )}
              </section>
            </div>
          )}
          <footer className="muse-project-footer">
            {revision != null && `${localized('Snapshot revision')} ${revision}`}
            {accountId && <span>{localized('Mail account connected')}</span>}
          </footer>
        </main>
      </ScrollRegion>
    );
  }
}
