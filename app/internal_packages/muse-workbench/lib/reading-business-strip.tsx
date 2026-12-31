import React from 'react';
import { FocusedPerspectiveStore, localized } from 'mailspring-exports';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import {
  businessContextForMessage,
  dateOrPendingField,
  dateOnlyField,
  stringField,
} from './workbench-data';

interface ReadingBusinessStripProps {
  message: any;
}

interface ReadingBusinessStripState {
  context: any;
  selectedProjectId: string | null;
}

const dateLabels: Record<string, string> = {
  pmc: 'PMC',
  customer_promised: '客户承诺',
  planned_ship: '计划出货',
  actual_ship: '实际出货',
};

export default class ReadingBusinessStrip extends React.Component<
  ReadingBusinessStripProps,
  ReadingBusinessStripState
> {
  static displayName = 'ReadingBusinessStrip';
  _unlisten?: () => void;

  state: ReadingBusinessStripState = { context: null, selectedProjectId: null };

  componentDidMount() {
    this._unlisten = MuseVirtualDirectoryStore.listen(this._refresh);
    this._refresh();
  }

  componentDidUpdate(previous: ReadingBusinessStripProps) {
    if (
      previous.message?.id !== this.props.message?.id ||
      previous.message?.accountId !== this.props.message?.accountId
    ) {
      this._refresh();
    }
  }

  componentWillUnmount() {
    this._unlisten?.();
  }

  _refresh = () => {
    const message = this.props.message;
    if (!message?.id || !message?.accountId) {
      this.setState({ context: null, selectedProjectId: null });
      return;
    }
    const context = businessContextForMessage(message.id, message.accountId);
    const projects = Array.isArray(context.projects) ? context.projects : [];
    const perspective: any = FocusedPerspectiveStore.current();
    const directory = context.available
      ? MuseVirtualDirectoryStore.boundSnapshot()?.snapshot.directories.find(
          (item) => item.dir_id === perspective?.virtualFolderId
        )
      : null;
    const preferredProjectId = directory?.project_id;
    const selectedProjectId = projects.some(
      (project: any) => project.project_id === preferredProjectId
    )
      ? preferredProjectId
      : projects.length === 1
        ? projects[0].project_id
        : null;
    this.setState({ context, selectedProjectId });
  };

  _onProjectChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    this.setState({ selectedProjectId: event.currentTarget.value || null });
  };

  _openDetails = () => AppEnv.commands.dispatch('muse-workbench:show-business');

  render() {
    const { context, selectedProjectId } = this.state;
    if (!context?.available || context.matchStatus !== 'exact' || !context.link) return null;
    const project = context.projects.find((item: any) => item.project_id === selectedProjectId);
    const customer = project
      ? context.customers.find((item: any) => item.customer_id === project.customer_id)
      : context.customers.length === 1
        ? context.customers[0]
        : null;
    const summary = stringField(context.link.summary);
    const mailTodo = stringField(context.link.todo);
    const projectStatus = stringField(project?.status);
    const projectNextStep = stringField(project?.next_step);
    const deadline = dateOnlyField(context.link.deadline);
    const dates = project
      ? Object.entries(dateLabels).map(([key, label]) => {
          const date = dateOrPendingField(project.key_dates?.[key]);
          return `${label} ${date}`;
        })
      : [];
    const hasContent = Boolean(
      summary || mailTodo || projectStatus || projectNextStep || deadline || dates.length
    );
    if (!hasContent) return null;
    const projects = context.projects as any[];
    const projectPath = [
      stringField(customer?.name),
      stringField(project?.title),
      stringField(project?.po),
    ].filter(Boolean);

    return (
      <section className="muse-reading-business" aria-label="Muse 业务参考">
        <div className="muse-reading-business-main">
          {projectPath.length > 0 && (
            <div className="muse-reading-path" title={projectPath.join(' › ')}>
              {projectPath.join(' › ')}
            </div>
          )}
          {projects.length > 1 && (
            <label className="muse-reading-project-select">
              <span>项目</span>
              <select
                aria-label="选择邮件关联项目"
                value={selectedProjectId || ''}
                onChange={this._onProjectChange}
              >
                <option value="">多个项目</option>
                {projects.map((item) => (
                  <option key={item.project_id} value={item.project_id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="muse-reading-business-details">
            {projectStatus && (
              <span>
                <b>项目现状</b>
                {projectStatus}
              </span>
            )}
            {projectNextStep && (
              <span>
                <b>项目下一步</b>
                {projectNextStep}
              </span>
            )}
            {mailTodo && (
              <span>
                <b>本封待办</b>
                {mailTodo}
              </span>
            )}
            {deadline && (
              <span>
                <b>截止</b>
                {deadline}
              </span>
            )}
            {dates.length > 0 && (
              <span>
                <b>关键日期</b>
                {dates.join(' · ')}
              </span>
            )}
            {summary && (
              <span className="muse-reading-mail-summary">
                <b>本封摘要</b>
                {summary}
              </span>
            )}
          </div>
        </div>
        <div className="muse-reading-business-meta">
          <span title={`当前快照 revision ${context.revision}`}>快照 r{context.revision}</span>
          <button type="button" onClick={this._openDetails} title="打开 Muse 业务信息">
            {localized('Details')}
          </button>
        </div>
      </section>
    );
  }
}
