import React from 'react';
import { DatabaseStore, Message, localized } from 'mailspring-exports';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import {
  boundWorkbenchData,
  exactLinkForMessage,
  stringField,
  dateOrPendingField,
} from './workbench-data';
import { uniqueMessageByHeaderId } from '../../../src/virtual-message-filter';

interface Props {
  draft: Message;
}

interface State {
  projects: any[];
  customerByProject: Map<string, any>;
  loading: boolean;
}

const dateLabels: Record<string, string> = {
  pmc: 'PMC',
  customer_promised: localized('Customer promised'),
  planned_ship: localized('Planned shipment'),
  actual_ship: localized('Actual shipment'),
};

/** Read-only project information lives beside ComposerView. Nothing here edits a Draft or MIME. */
export default class MuseComposerReferencePanel extends React.Component<Props, State> {
  static displayName = 'MuseComposerReferencePanel';

  _unlisten?: () => void;
  _request = 0;

  state: State = { projects: [], customerByProject: new Map(), loading: false };

  componentDidMount() {
    this._unlisten = MuseVirtualDirectoryStore.listen(this._load);
    this._load();
  }

  componentDidUpdate(previous: Props) {
    if (
      previous.draft.headerMessageId !== this.props.draft.headerMessageId ||
      previous.draft.replyToHeaderMessageId !== this.props.draft.replyToHeaderMessageId ||
      previous.draft.forwardedHeaderMessageId !== this.props.draft.forwardedHeaderMessageId
    ) {
      this._load();
    }
  }

  componentWillUnmount() {
    this._unlisten?.();
    this._request++;
  }

  _load = async () => {
    const request = ++this._request;
    const bound = boundWorkbenchData();
    if (!bound) {
      this.setState({ projects: [], customerByProject: new Map(), loading: false });
      return;
    }
    const props: any = AppEnv.isComposerWindow() ? AppEnv.getWindowProps() : {};
    const projectFromPage = stringField(
      props.museProjectId || AppEnv.savedState.museWorkbenchSelectedProjectId
    );
    let projectIds = projectFromPage ? [projectFromPage] : [];
    const relationHeaderId =
      this.props.draft.replyToHeaderMessageId || this.props.draft.forwardedHeaderMessageId;
    if (relationHeaderId) {
      const messages = await DatabaseStore.findAll<Message>(Message)
        .where({
          accountId: bound.accountId,
          headerMessageId: relationHeaderId,
        })
        .limit(0);
      const source = uniqueMessageByHeaderId(messages, relationHeaderId);
      const link = source && exactLinkForMessage(source.id, bound.accountId);
      if (link) projectIds = link.project_ids;
    }
    const projects = bound.snapshot.projects.filter((item) => projectIds.includes(item.project_id));
    const customerByProject = new Map(
      projects.map((project) => [
        project.project_id,
        bound.snapshot.customers.find((item) => item.customer_id === project.customer_id),
      ])
    );
    if (request === this._request) this.setState({ projects, customerByProject, loading: false });
  };

  render() {
    const { projects, customerByProject, loading } = this.state;
    if (!projects.length) return null;
    return (
      <aside
        className="muse-compose-reference"
        aria-label={localized('Read-only business reference')}
      >
        <div className="muse-compose-reference-heading">
          <span>{localized('Business reference')}</span>
          <span className="muse-read-only-badge">{localized('Read only')}</span>
        </div>
        {loading ? (
          <p className="muse-context-muted">{localized('Loading reference…')}</p>
        ) : (
          projects.map((project) => {
            const customer = customerByProject.get(project.project_id);
            const dates = project.key_dates || {};
            return (
              <section className="muse-compose-project" key={project.project_id}>
                <h3>{project.title}</h3>
                {stringField(customer?.name) && <div>{customer.name}</div>}
                {stringField(project.po) && (
                  <div className="muse-compose-meta">PO · {project.po}</div>
                )}
                {stringField(project.status) && (
                  <div className="muse-compose-meta">{project.status}</div>
                )}
                {stringField(project.next_step) && (
                  <div className="muse-compose-next">
                    <span>下一步</span>
                    <div>{project.next_step}</div>
                  </div>
                )}
                {Object.keys(dateLabels).map((key) => {
                  const date = dateOrPendingField(dates[key]);
                  return (
                    <div className="muse-compose-meta" key={key}>
                      {dateLabels[key]} · {date}
                    </div>
                  );
                })}
              </section>
            );
          })
        )}
      </aside>
    );
  }
}
